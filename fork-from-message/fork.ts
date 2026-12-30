import type {
  ComposerAttachment,
  ComposerDraftReplacement,
  ComposerDraftSnapshot,
  ComposerMention,
  ComposerSelection,
  PluginBrowserBbSdk,
  ThreadChatMessageReference,
} from "@get-bb/plugin-sdk/app";

type Sdk = Pick<PluginBrowserBbSdk, "threads">;
type MessageRow = Awaited<
  ReturnType<Sdk["threads"]["message"]>
>["message"];
type RowMention = Extract<MessageRow, { role: "user" }>["mentions"][number];
type ThreadEvent = Awaited<
  ReturnType<Sdk["threads"]["events"]["list"]>
>[number];
type TurnStarted = Extract<ThreadEvent, { type: "turn/started" }>;
type Thread = Pick<
  Awaited<ReturnType<Sdk["threads"]["get"]>>,
  | "id"
  | "title"
  | "projectId"
  | "environmentId"
  | "archivedAt"
  | "pinnedAt"
  | "sectionId"
  | "originKind"
  | "sourceThreadId"
>;

export interface Draft {
  text: string;
  mentions: ComposerMention[];
  attachments: readonly ComposerAttachment[];
}

export type ForkResult =
  | {
      kind: "forked";
      threadId: string;
      /** Null when forking after an assistant message. */
      draft: Draft | null;
      /** Set when the fork exists but could not take over every setting. */
      settingsError?: unknown;
    }
  /** Nothing precedes the message, so there is no history to fork. */
  | { kind: "empty"; projectId: string; draft: Draft };

const PAGE = 100;

/** The newest `turn/started` event before `beforeSeq` that satisfies `matches`. */
async function findLastTurn(
  sdk: Sdk,
  threadId: string,
  matches: (turn: TurnStarted) => boolean,
  beforeSeq?: number,
): Promise<TurnStarted | null> {
  for (;;) {
    const page = await sdk.threads.events.list({
      threadId,
      types: ["turn/started"],
      order: "desc",
      limit: PAGE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    for (const event of page) {
      if (event.type === "turn/started" && matches(event)) return event;
    }
    const last = page.at(-1);
    if (last === undefined || page.length < PAGE) return null;
    beforeSeq = last.seq;
  }
}

function turnId(turn: TurnStarted): string | null {
  return turn.scope.kind === "turn" ? turn.scope.turnId : null;
}

interface ForkPoint {
  /** The thread that ran the turn, which is the one BB can fork. */
  owner: Thread;
  sourceSeqEnd: number;
}

/**
 * Finds where to fork to keep everything up to and including the last turn
 * that started before `beforeSeq`, or null when no turn did.
 *
 * BB copies history into a fork and refuses to fork at a copied turn, because
 * the provider session belongs to the thread that ran it. Copies keep their
 * turn id, so follow it back to that thread; the history up to there is
 * identical.
 */
async function resolveForkPoint(
  sdk: Sdk,
  thread: Thread,
  beforeSeq: number,
): Promise<ForkPoint | null> {
  const turn = await findLastTurn(
    sdk,
    thread.id,
    // Subagent turns have a parent tool call.
    ({ data }) => data.parentToolCallId === undefined,
    beforeSeq,
  );
  if (turn === null) return null;
  const id = turnId(turn);
  let owner = thread;
  let sourceSeqEnd = turn.seq;
  while (owner.sourceThreadId !== null) {
    const threadId: string = owner.sourceThreadId;
    try {
      const [ancestor, original] = await Promise.all([
        sdk.threads.get({ threadId }),
        findLastTurn(sdk, threadId, (candidate) => turnId(candidate) === id),
      ]);
      if (original === null) break;
      owner = ancestor;
      sourceSeqEnd = original.seq;
    } catch (error) {
      // A deleted ancestor. The fork request fails if the turn was its.
      if (hasField(error, "status", 404)) break;
      throw error;
    }
  }
  return { owner, sourceSeqEnd };
}

function hasField(error: unknown, field: "status" | "code", value: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as Record<string, unknown>)[field] === value
  );
}

function toComposerMention(
  { start, end, resource }: RowMention,
  attachments: readonly ComposerAttachment[],
): ComposerMention | null {
  const at = { from: start, to: end, label: resource.label };
  switch (resource.kind) {
    case "thread":
      return {
        ...at,
        kind: "thread",
        threadId: resource.threadId,
        ...(resource.projectId === undefined
          ? {}
          : { projectId: resource.projectId }),
      };
    case "project":
      return { ...at, kind: "project", projectId: resource.projectId };
    case "section":
      return { ...at, kind: "section", sectionId: resource.sectionId };
    case "path":
      return {
        ...at,
        kind: "path",
        path: resource.path,
        source: resource.source,
        entryKind: resource.entryKind,
      };
    case "command":
      return {
        ...at,
        kind: "command",
        trigger: resource.trigger,
        name: resource.name,
        source: resource.source,
        origin: resource.origin,
        argumentHint: resource.argumentHint,
      };
    case "attachment":
      return attachments.some(({ path }) => path === resource.path)
        ? { ...at, kind: "attachment", path: resource.path }
        : null;
    // The stored item id does not name the mention provider that a composer
    // pill needs, so plugin mentions stay as their plain text.
    case "plugin":
      return null;
  }
}

async function readDraft(
  sdk: Sdk,
  message: ThreadChatMessageReference,
  projectId: string,
): Promise<Draft> {
  const { message: row } = await sdk.threads.message({
    threadId: message.threadId,
    seq: message.experimental_messageSeq,
  });
  // Grouped messages share one sequence, so a fork would drop the others.
  if (row.role === "user" && row.turnRequest.isGrouped) {
    throw new Error(
      "It was sent together with other messages, and BB cannot separate them",
    );
  }
  // The draft may be sent from another project, so name the files' owner.
  const attachments = message.experimental_attachments.map((attachment) =>
    attachment.hostId !== undefined || attachment.sourceProjectId !== undefined
      ? attachment
      : { ...attachment, sourceProjectId: projectId },
  );
  // Mention ranges index into the row's text, so use them only when it is the
  // text on screen.
  const mentions =
    row.role === "user" && row.text === message.text
      ? row.mentions.flatMap(
          (mention) => toComposerMention(mention, attachments) ?? [],
        )
      : [];
  return { text: message.text, mentions, attachments };
}

async function forkAt(
  sdk: Sdk,
  thread: Thread,
  { owner, sourceSeqEnd }: ForkPoint,
  selection: ComposerSelection | null,
) {
  const inherited = owner.id !== thread.id;
  if (inherited && owner.archivedAt !== null) {
    throw new Error(
      `This history belongs to the archived thread “${owner.title ?? "Untitled"}”. Unarchive it, then try again`,
    );
  }
  // BB gives a fork the last settings sent in the thread it forks. Use the ones
  // on screen instead, above all the permission mode: the pickers can hold
  // unsent changes, and the owner can be another thread.
  const sent = await sdk.threads.defaultExecutionOptions({
    threadId: thread.id,
  });
  const permissionMode = selection?.permissionMode ?? sent?.permissionMode;
  const model = selection?.model ?? sent?.model;
  const reasoningLevel = selection?.reasoningLevel ?? sent?.reasoningLevel;
  if (inherited && permissionMode === undefined) {
    throw new Error("BB has no saved permission mode for this thread");
  }
  let fork;
  try {
    fork = await sdk.threads.fork({
      sourceThreadId: owner.id,
      sourceSeqEnd,
      origin: "app",
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(inherited && thread.environmentId !== null
        ? {
            environment: {
              type: "reuse" as const,
              environmentId: thread.environmentId,
            },
          }
        : {}),
    });
  } catch (error) {
    // Editing a message deletes the turns after it, so a copied turn can be
    // missing from its owner even while that thread exists.
    if (
      thread.originKind === "fork" &&
      hasField(error, "code", "fork_source_session_unavailable")
    ) {
      throw new Error(
        "BB cannot fork this part of the history. If it was copied from another thread, that thread was since edited or deleted",
      );
    }
    throw error;
  }
  const threadId = fork.id;
  try {
    // The fork request takes none of these.
    if (
      inherited ||
      model !== sent?.model ||
      reasoningLevel !== sent?.reasoningLevel
    ) {
      await sdk.threads.update({
        threadId,
        ...(model === undefined ? {} : { model }),
        ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
        ...(inherited ? { sectionId: thread.sectionId } : {}),
      });
    }
    const pinned = thread.pinnedAt !== null;
    if (pinned !== (owner.pinnedAt !== null)) {
      await (pinned
        ? sdk.threads.pin({ threadId })
        : sdk.threads.unpin({ threadId }));
    }
    return { threadId };
  } catch (settingsError) {
    return { threadId, settingsError };
  }
}

/**
 * Forks after an assistant message's turn, or before a user message with that
 * message returned as a draft. BB forks between turns only. `selection` is what
 * the thread's composer pickers show.
 */
export async function forkFromMessage(
  sdk: Sdk,
  message: ThreadChatMessageReference,
  selection: ComposerSelection | null = null,
): Promise<ForkResult> {
  const isUser = message.role === "user";
  const thread = await sdk.threads.get({ threadId: message.threadId });
  const [point, draft] = await Promise.all([
    resolveForkPoint(
      sdk,
      thread,
      isUser ? message.experimental_messageSeq : message.sourceSeqEnd + 1,
    ),
    isUser ? readDraft(sdk, message, thread.projectId) : null,
  ]);
  if (point === null) {
    if (draft === null) throw new Error("This message has no turn to fork");
    return { kind: "empty", projectId: thread.projectId, draft };
  }
  return {
    kind: "forked",
    draft,
    ...(await forkAt(sdk, thread, point, selection)),
  };
}

/** Adds `draft` after whatever the composer already holds. */
export function appendDraft(
  current: ComposerDraftSnapshot,
  draft: Draft,
): ComposerDraftReplacement {
  const prefix = current.text === "" ? "" : `${current.text}\n\n`;
  const held = new Set(current.attachments.map(({ path }) => path));
  return {
    text: prefix + draft.text,
    mentions: [
      ...current.mentions,
      ...draft.mentions.map((mention) => ({
        ...mention,
        from: mention.from + prefix.length,
        to: mention.to + prefix.length,
      })),
    ],
    attachments: [
      ...current.attachments,
      ...draft.attachments.filter(({ path }) => !held.has(path)),
    ],
  };
}
