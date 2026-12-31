import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./host-contract.js";
import { MEMORY_CHANGED_CHANNEL, createProjectMemory } from "./memory.js";
import {
  MEMORY_WORKER_METADATA_ROLE,
  WORKER_METADATA_ROLE,
  WORKER_WAIT_TIMEOUT_MS,
  buildContextTurns,
  buildCuratedModelOptions,
  buildHarnessPrompt,
  extractConversationTurns,
  parseSuggestionsResponse,
  pickDefaultFastTarget,
  resolveExecutionTarget,
  type ProviderModelLike,
  type TimelineRowLike,
} from "./next-message-logic.js";
import {
  clickBehaviorSchema,
  dismissResultSchema,
  memoryStateSchema,
  memoryTextSchema,
  memoryUpdateResultSchema,
  pluginConfigStateSchema,
  storedModelSelectionSchema,
  storedThreadSuggestionsSchema,
  threadSuggestionsSchema,
  type ClickBehavior,
  type CuratedModelOption,
  type MemoryState,
  type PluginConfigState,
  type StoredModelSelection,
  type StoredThreadSuggestions,
  type ThreadSuggestions,
} from "./next-message-schemas.js";

export type {
  CuratedModelOption,
  MemoryState,
  PluginConfigState,
  ThreadSuggestions,
};

export const SUGGESTIONS_CHANGED_CHANNEL = "suggestions-changed";

const PLUGIN_ID = "next-message";
const MODEL_SELECTION_KEY = "config:model-selection";
const SUGGESTIONS_KEY_PREFIX = "suggestions:";
const RECONCILE_PAGE_SIZE = 100;

export const rpcContract = defineRpcContract({
  getConfig: {
    input: z.null(),
    output: pluginConfigStateSchema,
  },
  setModelSelection: {
    input: z
      .object({
        providerId: z.string().trim(),
        model: z.string().trim(),
        reasoningLevel: z.string().trim().optional(),
        serviceTier: z.string().trim().optional(),
      })
      .strict(),
    output: pluginConfigStateSchema,
  },
  getSuggestions: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
      })
      .strict(),
    output: threadSuggestionsSchema,
  },
  regenerate: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
      })
      .strict(),
    output: threadSuggestionsSchema,
  },
  dismiss: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        /** The suggestion the user accepted, when that is why it goes away. */
        accepted: z.string().trim().min(1).optional(),
      })
      .strict(),
    output: dismissResultSchema,
  },
  getMemory: {
    input: z.null(),
    output: memoryStateSchema,
  },
  updateMemory: {
    input: z.object({ projectId: z.string().trim().min(1) }).strict(),
    output: memoryUpdateResultSchema,
  },
  saveMemory: {
    input: z
      .object({ projectId: z.string().trim().min(1), text: memoryTextSchema })
      .strict(),
    output: dismissResultSchema,
  },
  clearMemory: {
    input: z.object({ projectId: z.string().trim().min(1) }).strict(),
    output: dismissResultSchema,
  },
});

function storageKey(threadId: string): string {
  return `${SUGGESTIONS_KEY_PREFIX}${threadId}`;
}

/** One prompt being answered, possibly by a hidden worker thread. */
interface ModelRun {
  controller: AbortController;
  workerThreadId: string | null;
  /** Why the worker's turn failed, when that is what aborted the wait. */
  workerError?: Error;
}

interface ActiveGeneration extends ModelRun {
  /** Settles once the worker is cleaned up. Never rejects. */
  done: Promise<unknown>;
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Auto-suggest after turns",
      default: true,
    },
    clickBehavior: {
      type: "select",
      label: "Tap / Tab behavior",
      options: ["send", "fill"],
      experimental_optionLabels: {
        send: "Send immediately (Shift+Tab / Shift+click to edit)",
        fill: "Fill input box (Shift+Tab / Shift+click to send)",
      },
      default: "send",
    },
    suggestionCount: {
      type: "number",
      label: "Suggestions per turn",
      experimental_schema: z.number().int().min(1).max(3),
      default: 3,
    },
    maxContextMessages: {
      type: "number",
      label: "Recent messages for context",
      experimental_schema: z.number().int().min(2).max(20),
      default: 8,
    },
    memory: {
      type: "boolean",
      label: "Learn from past replies",
      default: true,
    },
    customInstructions: {
      type: "string",
      label: "Style instructions (optional)",
      experimental_multiline: true,
      experimental_schema: z.string().max(1000),
      default: "",
    },
  });

  settings.onChange((next, prev) => {
    if (next.memory !== prev.memory) {
      bb.realtime.publish(MEMORY_CHANGED_CHANNEL, {});
    }
  });

  const loadedAt = Date.now();
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const inFlightByThread = new Map<string, ActiveGeneration>();
  // Includes cancelled generations that are still cleaning up their worker.
  const running = new Set<ActiveGeneration>();
  const modelRuns = new Set<ModelRun>();

  // Keep our ephemeral worker threads fast and tool-free.
  bb.agents.configure((context) => {
    if (context.pluginMetadata.role === WORKER_METADATA_ROLE) {
      return {
        tools: [],
        skills: [],
        instructions:
          "You are generating quick next-message suggestions. Do not call any tools, do not read files, and reply immediately with ONLY the requested JSON array of short strings.",
      };
    }
    if (context.pluginMetadata.role === MEMORY_WORKER_METADATA_ROLE) {
      return {
        tools: [],
        skills: [],
        instructions:
          "You are summarizing how a user replies. Do not call any tools, do not read files, and reply immediately with ONLY the requested bullets.",
      };
    }
    return { tools: [], skills: [] };
  });

  async function readStoredModelSelection(): Promise<StoredModelSelection | null> {
    const raw = await bb.storage.kv.get<unknown>(MODEL_SELECTION_KEY);
    if (raw == null) return null;
    const parsed = storedModelSelectionSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  async function writeStoredModelSelection(
    selection: StoredModelSelection,
  ): Promise<void> {
    await bb.storage.kv.set(MODEL_SELECTION_KEY, selection);
  }

  async function discoverCuratedModels(): Promise<CuratedModelOption[]> {
    let codexAvailable = true;
    let claudeAvailable = true;
    let codexModels: readonly ProviderModelLike[] = [];
    let claudeModels: readonly ProviderModelLike[] = [];

    try {
      const providers = await bb.sdk.providers.list();
      const codex = providers.find((p) => p.id === "codex");
      const claude = providers.find((p) => p.id === "claude-code");
      codexAvailable = codex ? Boolean(codex.available) : false;
      claudeAvailable = claude ? Boolean(claude.available) : false;
    } catch {
      // Fall back to optimistic defaults when provider list isn't mocked/available.
    }

    const [codexRes, claudeRes] = await Promise.allSettled([
      codexAvailable
        ? bb.sdk.providers.models({ providerId: "codex" })
        : Promise.resolve(null),
      claudeAvailable
        ? bb.sdk.providers.models({ providerId: "claude-code" })
        : Promise.resolve(null),
    ]);

    if (codexRes.status === "fulfilled" && codexRes.value?.models) {
      codexModels = codexRes.value.models.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        description: m.description,
      }));
    }
    if (claudeRes.status === "fulfilled" && claudeRes.value?.models) {
      claudeModels = claudeRes.value.models.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        description: m.description,
      }));
    }

    return buildCuratedModelOptions({
      codexAvailable,
      codexModels,
      claudeAvailable,
      claudeModels,
    });
  }

  async function readSettings() {
    const [raw, storedSelection] = await Promise.all([
      settings.get(),
      readStoredModelSelection(),
    ]);
    const clickBehavior: ClickBehavior = clickBehaviorSchema.parse(
      raw.clickBehavior,
    );
    return {
      enabled: raw.enabled,
      providerId: storedSelection?.providerId.trim() ?? "",
      model: storedSelection?.model.trim() ?? "",
      reasoningLevel: storedSelection?.reasoningLevel.trim() ?? "",
      serviceTier: storedSelection?.serviceTier.trim() ?? "",
      suggestionCount: raw.suggestionCount,
      clickBehavior,
      maxContextMessages: raw.maxContextMessages,
      memoryEnabled: raw.memory,
      customInstructions: raw.customInstructions,
    };
  }

  async function buildConfigState(): Promise<PluginConfigState> {
    const [resolved, curatedModels] = await Promise.all([
      readSettings(),
      discoverCuratedModels(),
    ]);
    const fallback = !resolved.providerId
      ? pickDefaultFastTarget(curatedModels)
      : null;

    return {
      enabled: resolved.enabled,
      providerId: resolved.providerId || fallback?.providerId || "",
      model: resolved.model || fallback?.model || "",
      reasoningLevel:
        resolved.reasoningLevel || fallback?.reasoningLevel || "low",
      serviceTier: resolved.serviceTier || fallback?.serviceTier || "",
      suggestionCount: resolved.suggestionCount,
      clickBehavior: resolved.clickBehavior,
      maxContextMessages: resolved.maxContextMessages,
      curatedModels,
    };
  }

  async function readStored(
    threadId: string,
  ): Promise<StoredThreadSuggestions | null> {
    const raw = await bb.storage.kv.get<unknown>(storageKey(threadId));
    if (raw == null) return null;
    const parsed = storedThreadSuggestionsSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  async function writeStored(state: StoredThreadSuggestions): Promise<void> {
    await bb.storage.kv.set(storageKey(state.threadId), state);
    bb.realtime.publish(SUGGESTIONS_CHANGED_CHANNEL, {
      threadId: state.threadId,
    });
  }

  async function cleanupWorker(workerThreadId: string): Promise<void> {
    try {
      await bb.sdk.threads.stop({ threadId: workerThreadId });
    } catch {
      // Worker may already be idle or gone.
    }
    try {
      await bb.sdk.threads.delete({
        threadId: workerThreadId,
        childThreadsConfirmed: true,
      });
    } catch {
      // Best-effort cleanup.
    }
  }

  function cancelInFlight(threadId: string): boolean {
    const existing = inFlightByThread.get(threadId);
    if (!existing) return false;
    inFlightByThread.delete(threadId);
    // The generation's own `finally` stops and deletes its worker.
    existing.controller.abort(new Error("Suggestion cancelled"));
    return true;
  }

  async function clearStored(threadId: string): Promise<void> {
    const hadInFlight = cancelInFlight(threadId);
    const hadStored = (await bb.storage.kv.get(storageKey(threadId))) != null;
    await bb.storage.kv.delete(storageKey(threadId));
    if (hadStored || hadInFlight) {
      bb.realtime.publish(SUGGESTIONS_CHANGED_CHANNEL, { threadId });
    }
  }

  function toPublicState(
    threadId: string,
    stored: StoredThreadSuggestions | null,
    resolved: Awaited<ReturnType<typeof readSettings>>,
  ): ThreadSuggestions {
    return {
      threadId,
      status: stored?.status ?? "idle",
      suggestions: stored?.suggestions ?? [],
      generatedAt: stored?.generatedAt ?? null,
      providerId: stored?.providerId ?? null,
      model: stored?.model ?? null,
      error: stored?.error ?? null,
      clickBehavior: resolved.clickBehavior,
      enabled: resolved.enabled,
    };
  }

  /**
   * Workers run in a fresh personal folder, not the thread's checkout: the
   * prompt carries untrusted transcript text and needs no files.
   */
  async function findPersonalProjectId(): Promise<string> {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const personal = projects.find((project) => project.kind === "personal");
    if (!personal) throw new Error("bb's personal project is unavailable");
    return personal.id;
  }

  /**
   * Resolve the enrolled host where ephemeral Codex CLI suggestions should run.
   * Prefers the server's primary host (matching personal-workspace behavior),
   * then the source thread's environment host, then any connected host.
   */
  async function resolveCodexHostId(
    sourceEnvironmentId: string | null | undefined,
    signal: AbortSignal,
  ): Promise<string> {
    try {
      const config = await bb.sdk.system.config({ signal });
      if (config.primaryHostId) return config.primaryHostId;
    } catch {
      // Fall through to environment or host lookup.
    }
    if (sourceEnvironmentId) {
      try {
        const env = await bb.sdk.environments.get({
          environmentId: sourceEnvironmentId,
          signal,
        });
        if (env.hostId) return env.hostId;
      } catch {
        // Fall through to host lookup.
      }
    }
    const hosts = await bb.sdk.hosts.list({ signal });
    const connected = hosts.find((h) => h.status === "connected") ?? hosts[0];
    if (!connected) {
      throw new Error("No connected host is available to run Codex");
    }
    return connected.id;
  }

  type ResolvedSettings = Awaited<ReturnType<typeof readSettings>>;
  type ExecutionTarget = ReturnType<typeof resolveExecutionTarget>;

  async function resolveTarget(
    resolved: ResolvedSettings,
    sourceProviderId: string,
  ): Promise<ExecutionTarget> {
    return resolveExecutionTarget({
      configuredProviderId: resolved.providerId,
      configuredModel: resolved.model,
      configuredReasoningLevel: resolved.reasoningLevel,
      configuredServiceTier: resolved.serviceTier,
      sourceProviderId,
      fallbackFastTarget: !resolved.providerId
        ? pickDefaultFastTarget(await discoverCuratedModels())
        : null,
    });
  }

  /** Answer one prompt. The caller must call `endModelRun` afterwards. */
  async function completePrompt(args: {
    prompt: string;
    target: ExecutionTarget;
    source: { threadId: string; environmentId: string | null };
    worker: { role: string; title: string };
    run: ModelRun;
  }): Promise<string> {
    const { prompt, target, source, run } = args;
    const { signal } = run.controller;
    if (target.providerId === "codex") {
      // Run Codex via `codex exec --ephemeral` on the host so these requests
      // never persist sessions into the Codex app's Recent chats.
      const hostId = await resolveCodexHostId(source.environmentId, signal);
      signal.throwIfAborted();
      const res = await host.call(
        "completeCodex",
        {
          prompt,
          ...(target.model ? { model: target.model } : {}),
          ...(target.reasoningLevel
            ? { reasoningLevel: target.reasoningLevel }
            : {}),
          ...(target.serviceTier ? { serviceTier: target.serviceTier } : {}),
        },
        { hostId, signal, timeoutMs: WORKER_WAIT_TIMEOUT_MS },
      );
      if (res.leanError) {
        bb.log.warn(
          `Codex needed its full setup to answer, which is slower: ${res.leanError}`,
        );
      }
      return res.output;
    }

    modelRuns.add(run);
    const personalProjectId = await findPersonalProjectId();
    signal.throwIfAborted();
    const worker = await bb.sdk.threads.spawn({
      projectId: personalProjectId,
      environment: { type: "host", workspace: { type: "personal" } },
      permissionMode: "accept-edits",
      visibility: "hidden",
      title: args.worker.title,
      prompt,
      ...target,
      pluginMetadata: {
        role: args.worker.role,
        sourceThreadId: source.threadId,
      },
    });
    // Set before the next await so thread.failed can find this run.
    run.workerThreadId = worker.id;
    signal.throwIfAborted();

    await bb.sdk.threads.wait({
      threadId: worker.id,
      status: "idle",
      timeoutMs: WORKER_WAIT_TIMEOUT_MS,
      signal,
    });
    const res = await bb.sdk.threads.output({ threadId: worker.id, signal });
    return res.output ?? "";
  }

  async function endModelRun(run: ModelRun): Promise<void> {
    modelRuns.delete(run);
    if (run.workerThreadId) await cleanupWorker(run.workerThreadId);
  }

  const memory = createProjectMemory({
    bb,
    isEnabled: async () => (await readSettings()).memoryEnabled,
    async complete({ prompt, sourceThreadId, signal: updateSignal }) {
      // Its own controller: a failed worker aborts the run, not the update.
      const run: ModelRun = {
        controller: new AbortController(),
        workerThreadId: null,
      };
      const { signal } = run.controller;
      const onCancel = () => run.controller.abort(updateSignal.reason);
      updateSignal.addEventListener("abort", onCancel, { once: true });
      try {
        updateSignal.throwIfAborted();
        const [resolved, thread] = await Promise.all([
          readSettings(),
          bb.sdk.threads.get({ threadId: sourceThreadId, signal }),
        ]);
        const target = await resolveTarget(resolved, thread.providerId);
        signal.throwIfAborted();
        return await completePrompt({
          prompt,
          // Finding patterns needs a little more thought than one suggestion.
          target:
            target.providerId === "codex" && target.reasoningLevel === "low"
              ? { ...target, reasoningLevel: "medium" }
              : target,
          source: {
            threadId: sourceThreadId,
            environmentId: thread.environmentId,
          },
          worker: {
            role: MEMORY_WORKER_METADATA_ROLE,
            title: "Next Message memory",
          },
          run,
        });
      } catch (err) {
        throw run.workerError ?? err;
      } finally {
        updateSignal.removeEventListener("abort", onCancel);
        await endModelRun(run);
      }
    },
  });

  interface GenerateArgs {
    threadId: string;
    threadTitle?: string | null;
    lastAssistantText?: string | null;
    /** Started by a finished turn, so it obeys the auto-suggest setting. */
    automatic?: boolean;
  }

  function generateForThread(args: GenerateArgs): Promise<ThreadSuggestions> {
    cancelInFlight(args.threadId);
    const generation: ActiveGeneration = {
      controller: new AbortController(),
      workerThreadId: null,
      done: Promise.resolve(),
    };
    // Registered before the first await so a cancel can never miss it.
    inFlightByThread.set(args.threadId, generation);
    running.add(generation);

    const result = runGeneration(args, generation).finally(() => {
      running.delete(generation);
      if (inFlightByThread.get(args.threadId) === generation) {
        inFlightByThread.delete(args.threadId);
      }
    });
    generation.done = result.catch(() => {});
    return result;
  }

  async function runGeneration(
    args: GenerateArgs,
    generation: ActiveGeneration,
  ): Promise<ThreadSuggestions> {
    const { threadId } = args;
    const { signal } = generation.controller;
    const resolved = await readSettings();

    const save = async (
      state: Omit<StoredThreadSuggestions, "threadId">,
    ): Promise<ThreadSuggestions> => {
      // A cancelled generation must not overwrite what the cancel cleared.
      signal.throwIfAborted();
      const stored = { threadId, ...state };
      await writeStored(stored);
      return toPublicState(threadId, stored, resolved);
    };

    try {
      signal.throwIfAborted();
      if (args.automatic && !resolved.enabled) {
        return toPublicState(threadId, null, resolved);
      }

      const sourceThread = await bb.sdk.threads.get({ threadId, signal });
      const target = await resolveTarget(resolved, sourceThread.providerId);
      const usedModel = {
        providerId: target.providerId ?? null,
        model: target.model ?? null,
      };

      await save({
        status: "generating",
        suggestions: [],
        generatedAt: null,
        ...usedModel,
        error: null,
      });

      const timeline = await bb.sdk.threads.timeline({
        threadId,
        includeNestedRows: true,
        signal,
      });
      const turns = buildContextTurns({
        turns: extractConversationTurns(
          (timeline.rows ?? []) as readonly TimelineRowLike[],
        ),
        lastAssistantText: args.lastAssistantText,
        maxMessages: resolved.maxContextMessages,
      });
      if (turns.length === 0) {
        return await save({
          status: "idle",
          suggestions: [],
          generatedAt: Date.now(),
          ...usedModel,
          error: null,
        });
      }

      const prompt = buildHarnessPrompt({
        turns,
        count: resolved.suggestionCount,
        threadTitle: args.threadTitle ?? sourceThread.title ?? null,
        customInstructions: resolved.customInstructions,
        memory: resolved.memoryEnabled
          ? (await memory.read(sourceThread.projectId)).text
          : null,
      });
      const output = await completePrompt({
        prompt,
        target,
        source: { threadId, environmentId: sourceThread.environmentId },
        worker: {
          role: WORKER_METADATA_ROLE,
          title: "Next Message suggestion",
        },
        run: generation,
      });
      const suggestions = parseSuggestionsResponse(
        output,
        resolved.suggestionCount,
      );
      if (suggestions.length === 0) {
        throw new Error("The model returned no usable suggestions");
      }

      return await save({
        status: "ready",
        suggestions,
        generatedAt: Date.now(),
        ...usedModel,
        error: null,
      });
    } catch (err) {
      const failure = generation.workerError ?? err;
      if (signal.aborted && !generation.workerError) {
        return toPublicState(threadId, await readStored(threadId), resolved);
      }
      const message =
        failure instanceof Error ? failure.message : String(failure);
      bb.log.warn(
        `Failed to generate next-message suggestions for ${threadId}: ${message}`,
      );
      const errorState: StoredThreadSuggestions = {
        threadId,
        status: "error",
        suggestions: [],
        generatedAt: Date.now(),
        providerId: resolved.providerId || null,
        model: resolved.model || null,
        error: message,
      };
      // Skip the write if a newer generation or a cancel took over meanwhile.
      if (inFlightByThread.get(threadId) === generation) {
        await writeStored(errorState);
      }
      return toPublicState(threadId, errorState, resolved);
    } finally {
      await endModelRun(generation);
    }
  }

  /** Remove workers and "generating" states left by a crash or forced stop. */
  async function reconcileLeftovers(): Promise<void> {
    const leftovers: string[] = [];
    for (let offset = 0; ; offset += RECONCILE_PAGE_SIZE) {
      const page = await bb.sdk.threads.list({
        includeHidden: true,
        originPluginId: PLUGIN_ID,
        limit: RECONCILE_PAGE_SIZE,
        offset,
      });
      for (const thread of page) {
        if (
          thread.originPluginId === PLUGIN_ID &&
          thread.visibility === "hidden" &&
          thread.createdAt < loadedAt
        ) {
          leftovers.push(thread.id);
        }
      }
      if (page.length < RECONCILE_PAGE_SIZE) break;
    }
    await Promise.all(leftovers.map(cleanupWorker));

    for (const key of await bb.storage.kv.list(SUGGESTIONS_KEY_PREFIX)) {
      const threadId = key.slice(SUGGESTIONS_KEY_PREFIX.length);
      const stored = await readStored(threadId);
      if (stored?.status === "generating" && !inFlightByThread.has(threadId)) {
        await clearStored(threadId);
      }
    }
  }

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    if (thread.visibility === "hidden" || thread.archivedAt != null) {
      return;
    }
    void generateForThread({
      threadId: thread.id,
      threadTitle: thread.title ?? null,
      lastAssistantText,
      automatic: true,
    }).catch((err: unknown) => {
      bb.log.warn(`Could not suggest a next message: ${String(err)}`);
    });
    // Runs beside the suggestion, which uses the memory saved before it.
    void readSettings()
      .then(({ enabled }) =>
        enabled ? memory.updateIfDue(thread.projectId) : undefined,
      )
      .catch((err: unknown) => {
        bb.log.warn(`Could not check memory: ${String(err)}`);
      });
  });

  // A failed worker never becomes idle; end the wait instead of timing out.
  bb.events.on("thread.failed", ({ thread, error }) => {
    for (const run of modelRuns) {
      if (run.workerThreadId !== thread.id) continue;
      if (run.controller.signal.aborted) return;
      run.workerError = new Error(error ?? "The suggestion model failed");
      run.controller.abort(run.workerError);
      return;
    }
  });

  bb.events.on("thread.active", ({ thread }) => {
    if (thread.visibility === "hidden") return;
    void clearStored(thread.id);
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    if (thread.visibility === "hidden") return;
    void clearStored(thread.id);
  });

  bb.rpc.register(rpcContract, {
    async getConfig() {
      return buildConfigState();
    },
    async setModelSelection(input) {
      await writeStoredModelSelection({
        providerId: input.providerId,
        model: input.model,
        reasoningLevel: input.reasoningLevel ?? "",
        serviceTier: input.serviceTier ?? "",
      });
      return buildConfigState();
    },
    async getSuggestions({ threadId }) {
      const [stored, resolved] = await Promise.all([
        readStored(threadId),
        readSettings(),
      ]);
      return toPublicState(threadId, stored, resolved);
    },
    async regenerate({ threadId }) {
      return generateForThread({ threadId });
    },
    async dismiss({ threadId, accepted }) {
      await Promise.all([
        clearStored(threadId),
        accepted ? memory.recordAccepted(threadId, accepted) : undefined,
      ]);
      return { ok: true as const };
    },
    async getMemory() {
      const [{ memoryEnabled }, projects] = await Promise.all([
        readSettings(),
        memory.list(),
      ]);
      return { enabled: memoryEnabled, projects };
    },
    async updateMemory({ projectId }) {
      return { updated: await memory.update(projectId) };
    },
    async saveMemory({ projectId, text }) {
      await memory.save(projectId, text);
      return { ok: true as const };
    },
    async clearMemory({ projectId }) {
      await memory.clear(projectId);
      return { ok: true as const };
    },
  });

  const memoryProjectOption = {
    project: {
      type: "string",
      description: "Project ID (defaults to the current project)",
    },
  } as const;

  function requireProjectId(
    option: string | undefined,
    current: string | undefined,
  ): string {
    const projectId = option?.trim() || current;
    if (!projectId) {
      throw new PluginCliError("A project is required", {
        code: "missing_project_id",
        hint: "Pass `--project <id>`.",
      });
    }
    return projectId;
  }

  function describeMemory(projectId: string, text: string): string {
    return text || `No memory saved for ${projectId} yet.`;
  }

  bb.cli.register(
    defineCli({
      name: "next-message",
      summary:
        "Inspect or generate lightweight next-message suggestions for a thread",
      commands: {
        get: cliCommand({
          summary: "Show cached next-message suggestions for a thread",
          positionals: [
            {
              name: "threadId",
              description: "Target thread ID (defaults to current thread)",
              required: false,
            },
          ],
          options: {
            json: {
              type: "boolean",
              description: "Output machine-readable JSON",
            },
          },
          async run(input, ctx) {
            const threadId = input.positionals.threadId ?? ctx.threadId;
            if (!threadId) {
              throw new PluginCliError("threadId is required", {
                code: "missing_thread_id",
                hint: "Pass a thread id: `bb next-message get <threadId>`.",
              });
            }
            const [stored, resolved] = await Promise.all([
              readStored(threadId),
              readSettings(),
            ]);
            const state = toPublicState(threadId, stored, resolved);
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(state, null, 2) };
            }
            if (state.suggestions.length === 0) {
              return {
                exitCode: 0,
                stdout: `No suggestions cached for ${threadId} (status: ${state.status}).`,
              };
            }
            return {
              exitCode: 0,
              stdout: state.suggestions
                .map((item, index) => `${index + 1}. ${item}`)
                .join("\n"),
            };
          },
        }),
        generate: cliCommand({
          summary: "Generate fresh next-message suggestions for a thread",
          positionals: [
            {
              name: "threadId",
              description: "Target thread ID (defaults to current thread)",
              required: false,
            },
          ],
          options: {
            json: {
              type: "boolean",
              description: "Output machine-readable JSON",
            },
          },
          async run(input, ctx) {
            const threadId = input.positionals.threadId ?? ctx.threadId;
            if (!threadId) {
              throw new PluginCliError("threadId is required", {
                code: "missing_thread_id",
                hint: "Pass a thread id: `bb next-message generate <threadId>`.",
              });
            }
            const state = await generateForThread({ threadId });
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(state, null, 2) };
            }
            if (state.status === "error") {
              throw new PluginCliError(state.error ?? "Generation failed", {
                code: "generation_failed",
              });
            }
            if (state.suggestions.length === 0) {
              return {
                exitCode: 0,
                stdout: `No suggestions generated for ${threadId}.`,
              };
            }
            return {
              exitCode: 0,
              stdout: state.suggestions
                .map((item, index) => `${index + 1}. ${item}`)
                .join("\n"),
            };
          },
        }),
        clear: cliCommand({
          summary: "Clear cached suggestions for a thread",
          positionals: [
            {
              name: "threadId",
              description: "Target thread ID (defaults to current thread)",
              required: false,
            },
          ],
          async run(input, ctx) {
            const threadId = input.positionals.threadId ?? ctx.threadId;
            if (!threadId) {
              throw new PluginCliError("threadId is required", {
                code: "missing_thread_id",
                hint: "Pass a thread id: `bb next-message clear <threadId>`.",
              });
            }
            await clearStored(threadId);
            return {
              exitCode: 0,
              stdout: `Cleared suggestions for ${threadId}.`,
            };
          },
        }),
        "memory show": cliCommand({
          summary: "Show what was learned about your replies in a project",
          aliases: ["memory"],
          options: {
            ...memoryProjectOption,
            json: {
              type: "boolean",
              description: "Output machine-readable JSON",
            },
          },
          async run(input, ctx) {
            const projectId = requireProjectId(
              input.options.project,
              ctx.projectId,
            );
            const { text, replies, updatedAt, error } =
              await memory.read(projectId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(
                    { projectId, text, replies, updatedAt, error },
                    null,
                    2,
                  )
                : describeMemory(projectId, text),
            };
          },
        }),
        "memory update": cliCommand({
          summary: "Learn from new replies in a project now",
          options: memoryProjectOption,
          async run(input, ctx) {
            const projectId = requireProjectId(
              input.options.project,
              ctx.projectId,
            );
            let updated: boolean;
            try {
              updated = await memory.update(projectId);
            } catch (err) {
              throw new PluginCliError(
                err instanceof Error ? err.message : String(err),
                { code: "memory_update_failed" },
              );
            }
            if (!updated) {
              return {
                exitCode: 0,
                stdout: "Memory is already up to date.",
              };
            }
            const { text } = await memory.read(projectId);
            return { exitCode: 0, stdout: describeMemory(projectId, text) };
          },
        }),
        "memory clear": cliCommand({
          summary: "Delete a project's memory and start learning afresh",
          options: memoryProjectOption,
          async run(input, ctx) {
            const projectId = requireProjectId(
              input.options.project,
              ctx.projectId,
            );
            await memory.clear(projectId);
            return {
              exitCode: 0,
              stdout: `Cleared memory for ${projectId}.`,
            };
          },
        }),
        model: cliCommand({
          summary: "Show or set the provider and model used for suggestions",
          positionals: [
            {
              name: "providerId",
              description: "Provider ID (codex, claude-code, or match-thread)",
              required: false,
            },
            {
              name: "model",
              description: "Model ID (e.g. gpt-6-luna, claude-haiku-5-5, haiku)",
              required: false,
            },
          ],
          options: {
            reasoning: {
              type: "string",
              description: "Reasoning level (default: low)",
            },
            tier: {
              type: "string",
              description: "Service tier (e.g. fast)",
            },
          },
          async run(input) {
            if (!input.positionals.providerId) {
              const cfg = await buildConfigState();
              return {
                exitCode: 0,
                stdout:
                  cfg.providerId === "match-thread"
                    ? "Mode: match-thread"
                    : `Provider: ${cfg.providerId}\nModel: ${cfg.model || "(default)"}\nReasoning: ${cfg.reasoningLevel || "low"}`,
              };
            }
            const providerId = input.positionals.providerId.trim();
            const model = input.positionals.model?.trim() ?? "";
            await writeStoredModelSelection({
              providerId,
              model,
              reasoningLevel:
                providerId === "match-thread"
                  ? ""
                  : (input.options.reasoning?.trim() || "low"),
              serviceTier: input.options.tier?.trim() ?? "",
            });
            return {
              exitCode: 0,
              stdout:
                providerId === "match-thread"
                  ? "Next Message set to match each thread's provider."
                  : `Next Message set to ${providerId}${model ? ` / ${model}` : ""}.`,
            };
          },
        }),
      },
    }),
  );

  bb.onDispose(async () => {
    // Wait for cleanup: `bb` stops working once the dispose hooks finish.
    const threadIds = [...inFlightByThread.keys()];
    const pending = [...running].map((generation) => generation.done);
    await Promise.allSettled(threadIds.map(clearStored));
    await Promise.allSettled([...pending, memory.dispose()]);
  });

  void reconcileLeftovers().catch((err: unknown) => {
    bb.log.warn(`Could not clean up old suggestion workers: ${String(err)}`);
  });
}
