import {
  experimental_BbHttpError as BbHttpError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  MAX_ACCEPTED_SUGGESTIONS,
  MEMORY_FIRST_MOMENTS,
  MEMORY_FIRST_REPLIES,
  MEMORY_MAX_MOMENTS,
  buildMemoryPrompt,
  findUserLines,
  findReplyMoments,
  isMemoryUpdateDue,
  parseMemoryOutput,
  takeAcceptedSuggestion,
  toPastReply,
  type AcceptedSuggestion,
  type PastReply,
  type ReplyMoment,
} from "./memory-logic.js";
import {
  extractConversationTurns,
  type TimelineRowLike,
} from "./next-message-logic.js";
import {
  acceptedSuggestionsSchema,
  storedMemorySchema,
  type ProjectMemory,
  type StoredMemory,
} from "./next-message-schemas.js";

/** Sent when a project's memory, or whether memory is on, may have changed. */
export const MEMORY_CHANGED_CHANNEL = "memory-changed";

const MEMORY_KEY_PREFIX = "memory:";
const ACCEPTED_KEY = "accepted-suggestions";
const HISTORY_PAGE_SIZE = 200;
const HISTORY_MAX_PAGES = 10;
const TIMELINE_MAX_PAGES = 5;
const TIMELINE_CONCURRENCY = 4;

type Outcome = "updated" | "not-due" | "cancelled" | "edited";

/** An update or an edit that is running. A project has at most one. */
interface ActiveWork {
  controller: AbortController;
  promise: Promise<Outcome>;
}

export interface ProjectMemoryOptions {
  bb: BbPluginApi;
  isEnabled(): Promise<boolean>;
  /** Run one prompt on the suggestion model, as if for `sourceThreadId`. */
  complete(args: {
    prompt: string;
    sourceThreadId: string;
    signal: AbortSignal;
  }): Promise<string>;
}

function isNotFound(err: unknown): boolean {
  return err instanceof BbHttpError && err.status === 404;
}

const EMPTY_MEMORY: StoredMemory = {
  text: "",
  replies: 0,
  userLines: [],
  learnFrom: 0,
  coveredThrough: 0,
  updatedAt: null,
  failedThrough: 0,
  error: null,
};

/**
 * A short profile per project of how the user replies. It is read on every
 * suggestion and rebuilt only once enough new replies have come in.
 */
export function createProjectMemory(options: ProjectMemoryOptions) {
  const { bb } = options;
  const active = new Map<string, ActiveWork>();
  let disposed = false;
  /** Settles after the last queued write, so two accepts never overlap. */
  let acceptedWrites: Promise<void> = Promise.resolve();

  const key = (projectId: string) => `${MEMORY_KEY_PREFIX}${projectId}`;

  async function read(projectId: string): Promise<StoredMemory> {
    const raw = await bb.storage.kv.get<unknown>(key(projectId));
    const parsed = storedMemorySchema.safeParse(raw);
    return parsed.success ? parsed.data : EMPTY_MEMORY;
  }

  function announce(projectId: string): void {
    bb.realtime.publish(MEMORY_CHANGED_CHANNEL, { projectId });
  }

  async function write(projectId: string, memory: StoredMemory): Promise<void> {
    await bb.storage.kv.set(key(projectId), memory);
    announce(projectId);
  }

  async function readAccepted(): Promise<AcceptedSuggestion[]> {
    const raw = await bb.storage.kv.get<unknown>(ACCEPTED_KEY);
    const parsed = acceptedSuggestionsSchema.safeParse(raw);
    return parsed.success ? parsed.data : [];
  }

  /** The replies the user typed in the project after `since`, newest first. */
  async function readReplies(
    projectId: string,
    since: number,
    signal: AbortSignal,
  ): Promise<PastReply[]> {
    const replies: PastReply[] = [];
    const accepted = await readAccepted();
    let cursor: string | null = null;
    for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
      const result: Awaited<
        ReturnType<typeof bb.sdk.experimental_promptHistory.list>
      > = await bb.sdk.experimental_promptHistory.list({
        limit: HISTORY_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
        signal,
      });
      for (const entry of result.entries) {
        if (entry.createdAt <= since) return replies;
        if (entry.projectId !== projectId) continue;
        const reply = toPastReply(entry);
        if (!reply || takeAcceptedSuggestion(accepted, reply)) continue;
        replies.push(reply);
        if (replies.length === MEMORY_MAX_MOMENTS) return replies;
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return replies;
  }

  async function readThreadMoments(
    threadId: string,
    replies: readonly PastReply[],
    signal: AbortSignal,
  ): Promise<ReplyMoment[]> {
    const rows: TimelineRowLike[] = [];
    let older: { anchorId: string; anchorSeq: number } | null = null;
    let moments: ReplyMoment[] = [];
    for (let page = 0; page < TIMELINE_MAX_PAGES; page += 1) {
      const timeline: Awaited<ReturnType<typeof bb.sdk.threads.timeline>> =
        await bb.sdk.threads.timeline({
          threadId,
          includeNestedRows: true,
          ...(older
            ? {
                beforeAnchorId: older.anchorId,
                beforeAnchorSeq: older.anchorSeq,
              }
            : {}),
          signal,
        });
      rows.unshift(...((timeline.rows ?? []) as readonly TimelineRowLike[]));
      moments = findReplyMoments(extractConversationTurns(rows), replies);
      older = timeline.timelinePage?.olderCursor ?? null;
      if (!older || moments.length === replies.length) break;
    }
    return moments;
  }

  /** Read what the agent had said before each reply, oldest moment first. */
  async function readMoments(
    replies: readonly PastReply[],
    signal: AbortSignal,
  ): Promise<ReplyMoment[]> {
    const byThread = new Map<string, PastReply[]>();
    for (const reply of replies) {
      const list = byThread.get(reply.threadId) ?? [];
      list.push(reply);
      byThread.set(reply.threadId, list);
    }
    const threads = [...byThread];
    const moments: ReplyMoment[] = [];
    for (let i = 0; i < threads.length; i += TIMELINE_CONCURRENCY) {
      signal.throwIfAborted();
      const batch = await Promise.allSettled(
        threads
          .slice(i, i + TIMELINE_CONCURRENCY)
          .map(([threadId, list]) => readThreadMoments(threadId, list, signal)),
      );
      for (const result of batch) {
        if (result.status === "fulfilled") moments.push(...result.value);
        // Skip a deleted thread. Any other failure may pass, so stop here
        // rather than mark replies as learned that were never read.
        else if (!isNotFound(result.reason)) throw result.reason;
      }
    }
    signal.throwIfAborted();
    return moments.sort((a, b) => a.createdAt - b.createdAt);
  }

  async function runUpdate(
    projectId: string,
    manual: boolean,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const current = await read(projectId);
    const hasMemory = current.text.length > 0;
    // A manual update of an empty memory asks for the whole history.
    const wholeHistory = manual && !hasMemory;
    const newReplies = await readReplies(
      projectId,
      wholeHistory ? 0 : current.coveredThrough,
      signal,
    );

    if (manual) {
      if (!hasMemory && newReplies.length < MEMORY_FIRST_REPLIES) {
        throw new Error(
          `This project has ${newReplies.length} usable replies. Memory needs at least ${MEMORY_FIRST_REPLIES}.`,
        );
      }
      if (newReplies.length === 0) return "not-due";
    } else if (
      !isMemoryUpdateDue({
        hasMemory,
        replyTimes: newReplies.map((reply) => reply.createdAt),
        failedThrough: current.failedThrough,
      })
    ) {
      return "not-due";
    }

    announce(projectId);
    try {
      // Rebuilt from recent replies each time. Building on the last text would
      // keep a wrong habit for good, with nothing left to check it against.
      const learnFrom = wholeHistory ? 0 : current.learnFrom;
      const replies = await readReplies(projectId, learnFrom, signal);
      const moments = await readMoments(replies, signal);
      const latest = moments.at(-1);
      if (!latest || (!hasMemory && moments.length < MEMORY_FIRST_MOMENTS)) {
        throw new Error(
          "Could not find enough of the conversations behind these replies",
        );
      }
      const output = await options.complete({
        prompt: buildMemoryPrompt({ moments, userLines: current.userLines }),
        sourceThreadId: latest.threadId,
        signal,
      });
      const text = parseMemoryOutput(
        output,
        moments.length,
        current.userLines,
      );
      if (!text) throw new Error("The model returned no usable memory");
      // The user may have turned memory off while the model was working.
      if (!(await options.isEnabled())) return "cancelled";
      signal.throwIfAborted();
      await write(projectId, {
        text,
        replies: moments.length,
        userLines: current.userLines,
        learnFrom,
        coveredThrough: replies[0]!.createdAt,
        updatedAt: Date.now(),
        failedThrough: 0,
        error: null,
      });
      return "updated";
    } catch (err) {
      if (signal.aborted) return "cancelled";
      const message = err instanceof Error ? err.message : String(err);
      await write(projectId, {
        ...current,
        failedThrough: newReplies[0]!.createdAt,
        error: message,
      });
      throw err;
    }
  }

  /**
   * Give `work` the project to itself. Callers must first check `active`, in the
   * same tick, so two writers never overlap.
   */
  function occupy(
    projectId: string,
    work: (signal: AbortSignal) => Promise<Outcome>,
  ): Promise<Outcome> {
    const controller = new AbortController();
    const promise = work(controller.signal).finally(() => {
      active.delete(projectId);
      announce(projectId);
    });
    active.set(projectId, { controller, promise });
    return promise;
  }

  /** Stop a running update and wait until it can no longer write. */
  async function cancelActive(projectId: string): Promise<void> {
    const work = active.get(projectId);
    if (!work) return;
    work.controller.abort(new Error("Memory update cancelled"));
    await work.promise.catch(() => {});
  }

  /** Apply the user's own change. It wins over a running update. */
  async function edit(
    projectId: string,
    change: (current: StoredMemory) => StoredMemory,
  ): Promise<void> {
    while (active.has(projectId)) await cancelActive(projectId);
    await occupy(projectId, async () => {
      await write(projectId, change(await read(projectId)));
      return "edited";
    });
  }

  return {
    read,

    /** Remember that a reply came from a suggestion, so it is not learned from. */
    recordAccepted(threadId: string, text: string): Promise<void> {
      const acceptedAt = Date.now();
      const write = acceptedWrites.then(async () => {
        const accepted = await readAccepted();
        accepted.push({ threadId, text, acceptedAt });
        await bb.storage.kv.set(
          ACCEPTED_KEY,
          accepted.slice(-MAX_ACCEPTED_SUGGESTIONS),
        );
      });
      acceptedWrites = write.catch(() => {});
      return write;
    },

    /** Update in the background once enough new replies have come in. */
    async updateIfDue(projectId: string): Promise<void> {
      if (!(await options.isEnabled())) return;
      if (disposed || active.has(projectId)) return;
      try {
        await occupy(projectId, (signal) =>
          runUpdate(projectId, false, signal),
        );
      } catch (err) {
        bb.log.warn(`Could not update memory for ${projectId}: ${String(err)}`);
      }
    },

    /** Update now. Returns false when there was nothing new to learn from. */
    async update(projectId: string): Promise<boolean> {
      if (!(await options.isEnabled())) {
        throw new Error("Memory is turned off in the Next Message settings");
      }
      for (
        let work = active.get(projectId);
        work;
        work = active.get(projectId)
      ) {
        if ((await work.promise) === "updated") return true;
      }
      if (disposed) throw new Error("Next Message is shutting down");
      const outcome = await occupy(projectId, (signal) =>
        runUpdate(projectId, true, signal),
      );
      if (outcome === "cancelled") throw new Error("The update was cancelled");
      return outcome === "updated";
    },

    /** Store the user's edit. Later updates keep the lines they wrote. */
    async save(projectId: string, text: string): Promise<void> {
      await edit(projectId, (current) => ({
        ...current,
        text,
        userLines: findUserLines({
          text,
          previousText: current.text,
          previousUserLines: current.userLines,
        }),
        coveredThrough: current.coveredThrough || Date.now(),
        updatedAt: Date.now(),
        error: null,
      }));
    },

    /** Forget the profile and everything it was learned from. */
    async clear(projectId: string): Promise<void> {
      const now = Date.now();
      await edit(projectId, () => ({
        ...EMPTY_MEMORY,
        learnFrom: now,
        coveredThrough: now,
      }));
    },

    async list(): Promise<ProjectMemory[]> {
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      return Promise.all(
        projects.map(async (project) => {
          const memory = await read(project.id);
          return {
            projectId: project.id,
            projectName: project.name,
            text: memory.text,
            replies: memory.replies,
            updatedAt: memory.updatedAt,
            error: memory.error,
            updating: active.has(project.id),
          };
        }),
      );
    },

    async dispose(): Promise<void> {
      disposed = true;
      await Promise.all([
        acceptedWrites,
        ...[...active.keys()].map(cancelActive),
      ]);
    },
  };
}
