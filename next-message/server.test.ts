import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import { buildCodexExecArgs } from "./host.js";
import {
  WORKER_METADATA_ROLE,
  buildContextTurns,
  buildCuratedModelOptions,
  buildHarnessPrompt,
  extractConversationTurns,
  parseSuggestionsResponse,
  pickDefaultFastTarget,
  resolveExecutionTarget,
} from "./next-message-logic.js";

describe("next-message-logic", () => {
  it("builds curated Codex Luna and Claude Haiku options and picks a fast default", () => {
    const curated = buildCuratedModelOptions({
      codexAvailable: true,
      codexModels: [
        { id: "gpt-6.3-astra", displayName: "GPT-6.3-Astra" },
        {
          id: "gpt-6-luna",
          displayName: "GPT-6-Luna",
          description: "Fast and affordable",
        },
        { id: "gpt-5.6-luna", displayName: "GPT-5.6-Luna" },
      ],
      claudeAvailable: true,
      claudeModels: [
        { id: "claude-opus-5-6", displayName: "Opus 5.6" },
        {
          id: "claude-haiku-5-5",
          displayName: "Haiku 5.5",
          description: "Fastest for quick answers",
        },
        { id: "haiku", displayName: "Haiku 5.5 alias" },
      ],
    });

    expect(curated.map((m) => `${m.providerId}:${m.model}`)).toEqual([
      "codex:gpt-6-luna",
      "codex:gpt-5.6-luna",
      "claude-code:claude-haiku-5-5",
      "claude-code:haiku",
    ]);

    expect(pickDefaultFastTarget(curated)).toEqual({
      providerId: "codex",
      model: "gpt-6-luna",
      reasoningLevel: "low",
      serviceTier: "fast",
    });
  });

  it("resolves explicit model, fast fallback, or match-thread mode", () => {
    expect(
      resolveExecutionTarget({
        configuredProviderId: "claude-code",
        configuredModel: "claude-haiku-5-5",
        configuredReasoningLevel: "low",
        configuredServiceTier: "",
        sourceProviderId: "codex",
      }),
    ).toEqual({
      providerId: "claude-code",
      model: "claude-haiku-5-5",
      reasoningLevel: "low",
    });

    expect(
      resolveExecutionTarget({
        configuredProviderId: "match-thread",
        configuredModel: "",
        configuredReasoningLevel: "",
        configuredServiceTier: "",
        sourceProviderId: "codex",
      }),
    ).toEqual({
      providerId: "codex",
    });

    expect(
      resolveExecutionTarget({
        configuredProviderId: "",
        configuredModel: "",
        configuredReasoningLevel: "",
        configuredServiceTier: "",
        sourceProviderId: "codex",
        fallbackFastTarget: {
          providerId: "codex",
          model: "gpt-6-luna",
          reasoningLevel: "low",
          serviceTier: "fast",
        },
      }),
    ).toEqual({
      providerId: "codex",
      model: "gpt-6-luna",
      reasoningLevel: "low",
      serviceTier: "fast",
    });
  });

  it("extracts nested conversation turns and appends fallback lastAssistantText", () => {
    const turns = extractConversationTurns([
      {
        kind: "turn",
        children: [
          { kind: "conversation", role: "user", text: "Fix the failing test" },
          { kind: "tool", text: "ignored" },
          {
            kind: "conversation",
            role: "assistant",
            text: "Updated the assertion. Want me to run the full suite?",
          },
        ],
      },
    ]);
    expect(turns).toHaveLength(2);
    const context = buildContextTurns({
      turns,
      lastAssistantText:
        "Updated the assertion. Want me to run the full suite?",
      maxMessages: 4,
    });
    expect(context).toHaveLength(2);
  });

  it("keeps the decision in the middle of a long idle reply ahead of project habits", () => {
    const question = "Should I export the vocals as WAV or FLAC?";
    const reply = "a".repeat(1500) + question + "b".repeat(1500);
    const turns = buildContextTurns({
      turns: [{ role: "user", text: "Export lossless stems" }],
      lastAssistantText: reply,
      maxMessages: 8,
    });
    expect(turns.map((turn) => turn.text)).toEqual(["Export lossless stems", reply]);
    const prompt = buildHarnessPrompt({ turns, count: 1, memory: "Usually asks to commit" });
    expect(prompt).toContain("Usually asks to commit");
    expect(prompt).toContain(question);
    expect(prompt.indexOf("First suggestion:")).toBeGreaterThan(prompt.indexOf(question));
    expect(prompt).toContain("takes priority over project habits");
  });

  it("reserves space for earlier messages within the overall context budget", () => {
    const turns = buildContextTurns({
      turns: Array.from({ length: 6 }, () => ({ role: "user" as const, text: "x".repeat(2000) })),
      lastAssistantText: "y".repeat(9000),
      maxMessages: 8,
    });
    expect(turns[0]?.role).toBe("user");
    expect(turns.at(-1)?.text).toHaveLength(4800);
    expect(turns.reduce((n, turn) => n + turn.text.length, 0)).toBe(8000);
  });

  it("parses JSON arrays, fenced JSON, think blocks, and numbered lines", () => {
    expect(
      parseSuggestionsResponse(
        '<think>thinking...</think>\n```json\n["Run the full suite", "Commit this change"]\n```',
        3,
      ),
    ).toEqual(["Run the full suite", "Commit this change"]);

    expect(
      parseSuggestionsResponse(
        'Here you go:\n["Yes, run tests", "yes, run tests", "Show the diff"]',
        2,
      ),
    ).toEqual(["Yes, run tests", "Show the diff"]);

    expect(
      parseSuggestionsResponse("1. Looks good, ship it\n2. Add a unit test", 3),
    ).toEqual(["Looks good, ship it", "Add a unit test"]);
  });

  it("never turns errors, prose, or broken JSON into suggestions", () => {
    for (const output of [
      "",
      "[]",
      '["Run tests", "Comm',
      "You've hit your limit · resets 5pm",
      "I can't help with that.",
    ]) {
      expect(parseSuggestionsResponse(output, 3)).toEqual([]);
    }
  });

  it("builds a tool-free concise harness prompt from context turns", () => {
    const prompt = buildHarnessPrompt({
      turns: [
        { role: "user", text: "Refactor the parser" },
        { role: "assistant", text: "Done! Should I add benchmarks?" },
      ],
      count: 2,
      threadTitle: "Parser cleanup",
      customInstructions: "Keep replies under 6 words",
    });
    expect(prompt).toContain("Do NOT call any tools");
    expect(prompt).toContain("Keep replies under 6 words");
    expect(prompt).toContain("Thread title: Parser cleanup");
    expect(prompt).toContain("Assistant: Done! Should I add benchmarks?");
  });

  it("builds ephemeral codex exec arguments that never persist sessions", () => {
    const args = buildCodexExecArgs(
      {
        model: "gpt-6-luna",
        reasoningLevel: "low",
        serviceTier: "fast",
      },
      "out.txt",
    );
    expect(args).toContain("exec");
    expect(args).toContain("--ephemeral");
    expect(args).toContain("--sandbox");
    expect(args).toContain("read-only");
    expect(args).toContain("--output-last-message");
    expect(args).toContain("out.txt");
    expect(args).toContain("--model");
    expect(args).toContain("gpt-6-luna");
    expect(args).toContain('model_reasoning_effort="low"');
    expect(args).toContain('service_tier="fast"');
    expect(args[args.length - 1]).toBe("-");
  });
});

describe("next-message server plugin", () => {
  it("uses only public SDK imports", async () => {
    const scan = await experimental_scanPublicSdkOnly(
      path.resolve(__dirname, "."),
      {
        allow: [
          /^react($|\/)/,
          /^react-dom($|\/)/,
          /^sonner$/,
          /^@radix-ui\//,
          /^clsx$/,
          /^tailwind-merge$/,
          /^class-variance-authority$/,
          /^vaul$/,
          /^vitest($|\/)/,
          /^@testing-library\//,
          /^@\//,
        ],
      },
    );
    expect(scan.violations).toEqual([]);
    expect(scan.privateDependencies).toEqual([]);
  });

  it("defaults to fast Codex Luna, allows switching to Claude Haiku, spawns hidden worker on thread.idle, and cleans up", async () => {
    const thread = makeThreadResponse({
      id: "thr_demo",
      projectId: "proj_1",
      environmentId: "env_1",
      providerId: "codex",
      title: "Fix login",
    });

    const spawnCalls: unknown[] = [];
    const deleteCalls: string[] = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      settings: {
        suggestionCount: 2,
        clickBehavior: "send",
      },
      sdk: {
        providers: {
          list: async () =>
            [
              { id: "codex", available: true },
              { id: "claude-code", available: true },
            ] as never,
          models: async (args) =>
            ({
              models:
                args?.providerId === "codex"
                  ? [{ id: "gpt-6-luna", displayName: "GPT-6-Luna" }]
                  : [
                      { id: "claude-haiku-5-5", displayName: "Haiku 5.5" },
                      { id: "haiku", displayName: "Haiku 5.5 alias" },
                    ],
            }) as never,
        },
        projects: {
          list: async () => [{ id: "proj_personal", kind: "personal" }] as never,
        },
        threads: {
          list: async () => [],
          get: async () => thread,
          timeline: async () => ({
            rows: [
              {
                kind: "conversation",
                role: "user",
                text: "Fix the OAuth callback bug",
              },
              {
                kind: "conversation",
                role: "assistant",
                text: "Fixed the state check in auth.ts. Want me to run tests?",
              },
            ],
          }),
          spawn: async (args) => {
            spawnCalls.push(args);
            return makeThreadResponse({
              id: "thr_worker_1",
              projectId: thread.projectId,
              environmentId: thread.environmentId,
              providerId: args.providerId ?? "codex",
              visibility: "hidden",
            });
          },
          wait: async ({ threadId }) => ({
            matched: true as const,
            target: { kind: "status" as const, status: "idle" as const },
            thread: makeThreadResponse({ id: threadId, status: "idle" }),
            threadId,
          }),
          output: async () => ({
            output: JSON.stringify([
              "Run the auth tests",
              "Commit these changes",
            ]),
          }),
          stop: async () => ({ ok: true, status: "idle" as const }),
          delete: async ({ threadId }) => {
            deleteCalls.push(threadId);
            return { ok: true };
          },
        },
      },
    });

    await plugin(bb);

    // getConfig returns curated Codex Luna + Claude Haiku models and defaults to gpt-6-luna
    const initialConfig = (await harness.callRpc("getConfig", null)) as {
      providerId: string;
      model: string;
      curatedModels: Array<{ providerId: string; model: string }>;
    };
    expect(initialConfig.providerId).toBe("codex");
    expect(initialConfig.model).toBe("gpt-6-luna");
    expect(
      initialConfig.curatedModels.map((m) => `${m.providerId}:${m.model}`),
    ).toEqual([
      "codex:gpt-6-luna",
      "claude-code:claude-haiku-5-5",
      "claude-code:haiku",
    ]);

    // Switch to Claude Haiku via RPC
    const updated = (await harness.callRpc("setModelSelection", {
      providerId: "claude-code",
      model: "claude-haiku-5-5",
      reasoningLevel: "low",
    })) as { providerId: string; model: string };
    expect(updated.providerId).toBe("claude-code");
    expect(updated.model).toBe("claude-haiku-5-5");

    await harness.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText:
        "Fixed the state check in auth.ts. Want me to run tests?",
    });

    await vi.waitFor(async () => {
      const state = (await harness.callRpc("getSuggestions", {
        threadId: thread.id,
      })) as {
        status: string;
        suggestions: string[];
        providerId: string | null;
        model: string | null;
      };
      expect(state.status).toBe("ready");
      expect(state.suggestions).toEqual([
        "Run the auth tests",
        "Commit these changes",
      ]);
      expect(state.providerId).toBe("claude-code");
      expect(state.model).toBe("claude-haiku-5-5");
    });

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toEqual(
      expect.objectContaining({
        projectId: "proj_personal",
        environment: { type: "host", workspace: { type: "personal" } },
        permissionMode: "accept-edits",
        visibility: "hidden",
        providerId: "claude-code",
        model: "claude-haiku-5-5",
        reasoningLevel: "low",
        pluginMetadata: {
          role: WORKER_METADATA_ROLE,
          sourceThreadId: "thr_demo",
        },
      }),
    );
    expect(deleteCalls).toContain("thr_worker_1");

    // Clearing via thread.active removes stale suggestions
    await harness.emitThreadEvent("thread.active", { thread });
    await vi.waitFor(async () => {
      const cleared = (await harness.callRpc("getSuggestions", {
        threadId: thread.id,
      })) as { status: string; suggestions: string[] };
      expect(cleared.status).toBe("idle");
      expect(cleared.suggestions).toEqual([]);
    });

    // CLI model command
    const cliModel = await harness.runCli(["model", "codex", "gpt-6-luna"]);
    expect(cliModel.exitCode).toBe(0);
    expect(cliModel.stdout).toContain("codex / gpt-6-luna");

    await harness.dispose();
  });

  it("runs Codex suggestions through the ephemeral host entry without spawning a BB thread", async () => {
    const thread = makeThreadResponse({
      id: "thr_codex_demo",
      projectId: "proj_1",
      environmentId: "env_1",
      providerId: "codex",
      title: "Fix login",
    });

    const spawnCalls: unknown[] = [];
    const hostCalls: Array<{
      method: string;
      hostId: string;
      input: unknown;
    }> = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      settings: {
        suggestionCount: 2,
      },
      experimental_callHostRpc: async (call) => {
        hostCalls.push({
          method: call.method,
          hostId: call.hostId,
          input: call.input,
        });
        return {
          output: JSON.stringify(["Run the tests", "Show the diff"]),
        };
      },
      sdk: {
        system: {
          config: async () => ({ primaryHostId: "host_local" }) as never,
        },
        providers: {
          list: async () => [{ id: "codex", available: true }] as never,
          models: async () =>
            ({
              models: [{ id: "gpt-6-luna", displayName: "GPT-6-Luna" }],
            }) as never,
        },
        threads: {
          list: async () => [],
          get: async () => thread,
          timeline: async () => ({
            rows: [
              { kind: "conversation", role: "user", text: "Fix login" },
              {
                kind: "conversation",
                role: "assistant",
                text: "Done. Want me to run tests?",
              },
            ],
          }),
          spawn: async (args) => {
            spawnCalls.push(args);
            throw new Error("Codex should not spawn a persistent BB thread");
          },
        },
      },
    });

    await plugin(bb);

    await harness.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Done. Want me to run tests?",
    });

    await vi.waitFor(async () => {
      const state = (await harness.callRpc("getSuggestions", {
        threadId: thread.id,
      })) as {
        status: string;
        suggestions: string[];
        providerId: string | null;
        model: string | null;
      };
      expect(state.status).toBe("ready");
      expect(state.suggestions).toEqual(["Run the tests", "Show the diff"]);
      expect(state.providerId).toBe("codex");
      expect(state.model).toBe("gpt-6-luna");
    });

    expect(spawnCalls).toHaveLength(0);
    expect(hostCalls).toHaveLength(1);
    expect(hostCalls[0]).toEqual({
      method: "completeCodex",
      hostId: "host_local",
      input: expect.objectContaining({
        model: "gpt-6-luna",
        reasoningLevel: "low",
        serviceTier: "fast",
      }),
    });

    await harness.dispose();
  });

  it("aborts an in-flight Codex host call when dismissed and stays idle", async () => {
    const thread = makeThreadResponse({
      id: "thr_codex_cancel",
      projectId: "proj_1",
      environmentId: "env_1",
      providerId: "codex",
    });

    let capturedSignal: AbortSignal | undefined;
    let hostStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      hostStarted = resolve;
    });

    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      experimental_callHostRpc: async (call) => {
        capturedSignal = call.signal;
        hostStarted();
        await new Promise((_, reject) => {
          call.signal?.addEventListener("abort", () =>
            reject(call.signal?.reason ?? new Error("aborted")),
          );
        });
        return { output: '["Should not be saved"]' };
      },
      sdk: {
        system: {
          config: async () => ({ primaryHostId: "host_local" }) as never,
        },
        providers: {
          list: async () => [{ id: "codex", available: true }] as never,
          models: async () =>
            ({
              models: [{ id: "gpt-6-luna", displayName: "GPT-6-Luna" }],
            }) as never,
        },
        threads: {
          list: async () => [],
          get: async () => thread,
          timeline: async () => ({
            rows: [{ kind: "conversation", role: "user", text: "Hi" }],
          }),
        },
      },
    });

    await plugin(bb);

    const generating = harness.callRpc("regenerate", { threadId: thread.id });
    await startedPromise;
    await harness.callRpc("dismiss", { threadId: thread.id });
    await generating;

    expect(capturedSignal?.aborted).toBe(true);
    const state = (await harness.callRpc("getSuggestions", {
      threadId: thread.id,
    })) as { status: string; suggestions: string[] };
    expect(state).toMatchObject({ status: "idle", suggestions: [] });

    await harness.dispose();
  });

  it("reports Codex host RPC errors and falls back across host resolution sources", async () => {
    const thread = makeThreadResponse({
      id: "thr_codex_err",
      projectId: "proj_1",
      environmentId: "env_remote",
      providerId: "codex",
    });

    const hostIds: string[] = [];
    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      experimental_callHostRpc: async (call) => {
        hostIds.push(call.hostId);
        throw new Error("Codex CLI (`codex`) was not found on PATH");
      },
      sdk: {
        system: {
          config: async () => ({ primaryHostId: null }) as never,
        },
        environments: {
          get: async () => ({ id: "env_remote", hostId: "host_remote" }) as never,
        },
        providers: {
          list: async () => [{ id: "codex", available: true }] as never,
          models: async () =>
            ({
              models: [{ id: "gpt-6-luna", displayName: "GPT-6-Luna" }],
            }) as never,
        },
        threads: {
          list: async () => [],
          get: async () => thread,
          timeline: async () => ({
            rows: [{ kind: "conversation", role: "user", text: "Hi" }],
          }),
        },
      },
    });

    await plugin(bb);

    const result = (await harness.callRpc("regenerate", {
      threadId: thread.id,
    })) as { status: string; error: string | null; suggestions: string[] };
    expect(hostIds).toEqual(["host_remote"]);
    expect(result).toMatchObject({
      status: "error",
      suggestions: [],
      error: expect.stringContaining("not found on PATH"),
    });

    await harness.dispose();
  });
});

describe("next-message generation lifecycle", () => {
  function gate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  }

  async function setup(
    options: {
      onProvidersList?: () => Promise<void>;
      onSpawn?: () => Promise<void>;
      onOutput?: () => Promise<void>;
      waitForever?: boolean;
      output?: string;
      existingThreads?: ReturnType<typeof makeThreadResponse>[];
      stored?: Record<string, unknown>;
    } = {},
  ) {
    const thread = makeThreadResponse({ id: "thr_a", providerId: "claude-code" });
    const worker = makeThreadResponse({ id: "thr_w", visibility: "hidden" });
    const deleted: string[] = [];
    const waiting = vi.fn();
    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      sdk: {
        providers: {
          list: async () => {
            await options.onProvidersList?.();
            return [{ id: "claude-code", available: true }] as never;
          },
          models: async () => ({ models: [] }) as never,
        },
        projects: {
          list: async () => [{ id: "proj_personal", kind: "personal" }] as never,
        },
        threads: {
          list: async () => (options.existingThreads ?? []) as never,
          get: async () => thread,
          timeline: async () =>
            ({
              rows: [{ kind: "conversation", role: "user", text: "Hi" }],
            }) as never,
          spawn: async () => {
            await options.onSpawn?.();
            return worker;
          },
          wait: async ({ signal }) => {
            waiting();
            if (options.waitForever) {
              await new Promise((_, reject) => {
                signal!.addEventListener("abort", () => reject(signal!.reason));
              });
            }
            return {} as never;
          },
          output: async () => {
            await options.onOutput?.();
            return { output: options.output ?? '["Run the tests"]' };
          },
          stop: async () => ({ ok: true }) as never,
          delete: async ({ threadId }) => {
            // Slow enough that a dispose which does not wait would miss it.
            await new Promise((resolve) => setTimeout(resolve, 10));
            deleted.push(threadId);
            return { ok: true };
          },
        },
      },
    });
    for (const [key, value] of Object.entries(options.stored ?? {})) {
      await bb.storage.kv.set(key, value);
    }
    await plugin(bb);
    const call = (method: string) =>
      harness.callRpc(method, { threadId: "thr_a" }) as Promise<{
        status: string;
        suggestions: string[];
        error: string | null;
      }>;
    return { harness, thread, worker, deleted, waiting, call };
  }

  it.each(["onProvidersList", "onSpawn", "onOutput"] as const)(
    "stays cleared when dismissed during %s",
    async (step) => {
      const { open, opened } = gate();
      const reached = vi.fn();
      const { harness, deleted, call } = await setup({
        [step]: () => {
          reached();
          return opened;
        },
      });
      const generating = call("regenerate");
      await vi.waitFor(() => expect(reached).toHaveBeenCalled());
      await call("dismiss");
      open();
      await generating;

      expect(await call("getSuggestions")).toMatchObject({
        status: "idle",
        suggestions: [],
      });
      expect(deleted).toEqual(step === "onProvidersList" ? [] : ["thr_w"]);
      await harness.dispose();
    },
  );

  it("cancels an automatic generation as soon as the next turn starts", async () => {
    const { harness, thread, call } = await setup();
    await harness.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: "Done",
    });
    await harness.emitThreadEvent("thread.active", { thread });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await call("getSuggestions")).status).toBe("idle");
    await harness.dispose();
  });

  it("reports a failed worker right away and cleans it up", async () => {
    const { harness, worker, deleted, waiting, call } = await setup({
      waitForever: true,
    });
    const generating = call("regenerate");
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
    await harness.emitThreadEvent("thread.failed", {
      thread: worker,
      error: "Quota reached",
    });
    expect(await generating).toMatchObject({
      status: "error",
      suggestions: [],
      error: "Quota reached",
    });
    expect((await call("getSuggestions")).status).toBe("error");
    expect(deleted).toEqual(["thr_w"]);
    await harness.dispose();
  });

  it("reports unusable model output as an error", async () => {
    const { harness, call } = await setup({ output: "You've hit your limit" });
    expect(await call("regenerate")).toMatchObject({
      status: "error",
      suggestions: [],
    });
    await harness.dispose();
  });

  it("deletes the worker before a reload finishes", async () => {
    const { harness, deleted, waiting, call } = await setup({
      waitForever: true,
    });
    const generating = call("regenerate").catch(() => {});
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
    await harness.dispose();
    expect(deleted).toEqual(["thr_w"]);
    await generating;
  });

  it("cleans up leftovers at startup without touching other threads", async () => {
    const own = { originPluginId: "next-message", createdAt: 1 };
    const { harness, deleted, call } = await setup({
      existingThreads: [
        makeThreadResponse({ id: "thr_leak", visibility: "hidden", ...own }),
        makeThreadResponse({ id: "thr_visible", visibility: "visible", ...own }),
        makeThreadResponse({
          id: "thr_other",
          visibility: "hidden",
          originPluginId: "btw",
          createdAt: 1,
        }),
      ],
      stored: {
        "suggestions:thr_a": {
          threadId: "thr_a",
          status: "generating",
          suggestions: [],
          generatedAt: null,
          providerId: null,
          model: null,
          error: null,
        },
      },
    });
    await vi.waitFor(async () => {
      expect((await call("getSuggestions")).status).toBe("idle");
    });
    expect(deleted).toEqual(["thr_leak"]);
    await harness.dispose();
  });
});
