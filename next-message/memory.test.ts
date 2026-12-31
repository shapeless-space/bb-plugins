import { describe, expect, it, vi } from "vitest";
import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import {
  MEMORY_MAX_CHARS,
  buildMemoryPrompt,
  findReplyMoments,
  findUserLines,
  isMemoryUpdateDue,
  parseMemoryOutput,
  requiredEvidence,
  takeAcceptedSuggestion,
  toPastReply,
} from "./memory-logic.js";
import { buildHarnessPrompt } from "./next-message-logic.js";

const BULLETS = "- They ask for a review, then fix it all\n- They commit last";
/** What the model answers: each habit with the moments that show it. */
const CITED =
  "- [1, 2, 3] They ask for a review, then fix it all\n- [2, 3, 4] They commit last";
const KEY = "sk-abcdefghijklmnopqrstuvwxyz0123456789";

describe("memory logic", () => {
  const entry = (text: string, overrides = {}) => ({
    createdAt: 1,
    projectId: "proj_1",
    threadId: "thr_1",
    scope: "thread",
    input: [{ type: "text", text }],
    ...overrides,
  });

  it("learns only from short typed follow-ups", () => {
    expect(toPastReply(entry(" Commit\n it "))?.text).toBe("Commit it");
    for (const skipped of [
      entry("Start a thread", { scope: "project" }),
      entry("[bb automation due:auto_1] Run"),
      entry("See https://example.com"),
      entry(`Use ${KEY}`),
      entry("x ".repeat(200)),
      entry("  "),
      entry("Fix this", {
        input: [{ type: "text", text: "Fix this" }, { type: "localImage" }],
      }),
    ]) {
      expect(toPastReply(skipped)).toBeNull();
    }
  });

  it("pairs replies with the agent message before them and removes keys", () => {
    const reply = (text: string, createdAt: number) => ({
      text,
      createdAt,
      threadId: "thr_1",
    });
    const moments = findReplyMoments(
      [
        { role: "user", text: "Build it" },
        { role: "assistant", text: "Working" },
        { role: "assistant", text: `Built with ${KEY} and not committed.` },
        { role: "user", text: "Commit\nit" },
        { role: "assistant", text: "Committed." },
        { role: "user", text: "Commit it" },
      ],
      [reply("Commit it", 5), reply("Commit it", 2), reply("Not there", 9)],
    );
    expect(moments).toEqual([
      {
        agentEnding: "Built with … and not committed.",
        reply: "Commit it",
        threadId: "thr_1",
        createdAt: 2,
      },
      {
        agentEnding: "Committed.",
        reply: "Commit it",
        threadId: "thr_1",
        createdAt: 5,
      },
    ]);
  });

  it("pairs a repeated reply with its latest moment, not an old one", () => {
    // Updates read whole threads, so an already learned "Commit" is there too.
    const moments = findReplyMoments(
      [
        { role: "assistant", text: "Old work." },
        { role: "user", text: "Commit" },
        { role: "assistant", text: "New work." },
        { role: "user", text: "Commit" },
      ],
      [{ text: "Commit", createdAt: 9, threadId: "thr_1" }],
    );
    expect(moments.map((moment) => moment.agentEnding)).toEqual(["New work."]);
  });

  it("stays fast on a huge unbroken agent message", () => {
    const started = Date.now();
    findReplyMoments(
      [
        { role: "assistant", text: "a".repeat(2_000_000) },
        { role: "user", text: "ok" },
      ],
      [{ text: "ok", threadId: "t", createdAt: 1 }],
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("is due after 10 replies, then every 20, and waits 5 after a failure", () => {
    const due = (hasMemory: boolean, count: number, failedThrough = 0) =>
      isMemoryUpdateDue({
        hasMemory,
        failedThrough,
        replyTimes: Array.from({ length: count }, (_, i) => i + 1),
      });
    expect([due(false, 9), due(false, 10)]).toEqual([false, true]);
    expect([due(true, 19), due(true, 20)]).toEqual([false, true]);
    expect([due(true, 24, 20), due(true, 25, 20)]).toEqual([false, true]);
  });

  it("keeps whole bullets within the limit and rejects anything else", () => {
    expect(parseMemoryOutput(`Here:\n${CITED}\n`, 10)).toBe(BULLETS);
    expect(
      parseMemoryOutput("You've hit your limit · resets 5pm", 10),
    ).toBeNull();
    expect(parseMemoryOutput("- No evidence given", 10)).toBeNull();
    const long = Array.from(
      { length: 9 },
      () => `- [1, 2, 3] ${"x".repeat(150)}`,
    );
    const kept = parseMemoryOutput(long.join("\n"), 10)!;
    expect(kept.length).toBeLessThanOrEqual(MEMORY_MAX_CHARS);
    expect(kept.split("\n").every((line) => line.length === 152)).toBe(true);
  });

  it("saves only habits that enough different replies show", () => {
    const save = (line: string, count = 10) => parseMemoryOutput(line, count);
    expect(save("- [1, 2, 3] They push")).toBe("- They push");
    expect(save("- [1, 2] They push")).toBeNull();
    // Repeated and made-up numbers are not evidence.
    expect(save("- [1, 1, 2, 0, 99] They push")).toBeNull();
    // One exception among many replies needs more than three.
    expect([10, 48, 49, 80].map(requiredEvidence)).toEqual([3, 3, 4, 5]);
    expect(save("- [1, 2, 3] They push", 80)).toBeNull();
    expect(save("- [1, 2, 3, 4, 5] They push", 80)).toBe("- They push");
  });

  it("cuts rare exceptions out of a habit", () => {
    const save = (habit: string) =>
      parseMemoryOutput(`- [1, 2, 3] ${habit}`, 10);
    expect(
      save("After a review, they fix and commit; they may say not to push."),
    ).toBe("- After a review, they fix and commit.");
    expect(save("They commit and push, sometimes in two messages.")).toBe(
      "- They commit and push.",
    );
    expect(save("When they finish, they may push.")).toBeNull();
    expect(save("They might push.")).toBeNull();
  });

  it("keeps the user's lines first and tells the model not to repeat them", () => {
    const userLines = ["- Always push"];
    expect(parseMemoryOutput(CITED, 10, userLines)).toBe(
      `- Always push\n${BULLETS}`,
    );
    const moments = [
      { agentEnding: "Done.", reply: "Commit", threadId: "t", createdAt: 1 },
    ];
    const heading = "The user wrote these points themselves.";
    expect(buildMemoryPrompt({ moments, userLines })).toContain(heading);
    expect(buildMemoryPrompt({ moments, userLines: [] })).not.toContain(heading);
  });

  it("tells the user's lines from the learned ones", () => {
    expect(
      findUserLines({
        text: "- Learned\n\n- Mine\n- Learned, but reworded\n",
        previousText: "- Mine\n- Learned\n- Learned, but wrong",
        previousUserLines: ["- Mine"],
      }),
    ).toEqual(["- Mine", "- Learned, but reworded"]);
  });

  it("matches one unchanged reply to each accepted suggestion", () => {
    const minute = 60_000;
    const at = 100 * minute;
    const reply = (createdAt: number, overrides = {}) => ({
      text: "Commit it",
      threadId: "thr_1",
      createdAt,
      ...overrides,
    });
    const take = (item: ReturnType<typeof reply>) =>
      takeAcceptedSuggestion(
        [{ threadId: "thr_1", text: "Commit  it", acceptedAt: at }],
        item,
      );
    // Sent at once, or filled in and sent a little later.
    expect(take(reply(at - 50))).toBe(true);
    expect(take(reply(at + 5 * minute))).toBe(true);
    // Typed at another time, in another thread, or edited first.
    expect(take(reply(at - 5 * minute))).toBe(false);
    expect(take(reply(at + 60 * minute))).toBe(false);
    expect(take(reply(at, { threadId: "thr_2" }))).toBe(false);
    expect(take(reply(at, { text: "Commit it and push" }))).toBe(false);

    const accepted = [{ threadId: "thr_1", text: "Commit it", acceptedAt: at }];
    expect(takeAcceptedSuggestion(accepted, reply(at))).toBe(true);
    expect(takeAcceptedSuggestion(accepted, reply(at + 1))).toBe(false);
  });

  it("adds memory to the suggestion prompt only when there is some", () => {
    const base = {
      turns: [{ role: "assistant" as const, text: "Done!" }],
      count: 2,
    };
    expect(buildHarnessPrompt({ ...base, memory: "" })).not.toContain("tends to");
    expect(buildHarnessPrompt({ ...base, memory: BULLETS })).toContain(BULLETS);
  });
});

describe("project memory", () => {
  function setup(settings: Record<string, unknown> = {}) {
    const thread = makeThreadResponse({
      id: "thr_1",
      projectId: "proj_1",
      providerId: "codex",
    });
    let sent = 0;
    const replies: {
      text: string;
      createdAt: number;
      projectId: string;
      threadId: string;
    }[] = [];
    const prompts = { memory: [] as string[], suggestion: [] as string[] };
    const hooks = {
      onMemory: async (_signal?: AbortSignal): Promise<string> => CITED,
      /** Runs before a thread is read for memory; throw to fail that read. */
      onReadThread: (_threadId: string): void => {},
    };
    const { bb, harness } = createFakePluginHost({
      pluginId: "next-message",
      settings,
      experimental_callHostRpc: async (call) => {
        const { prompt } = call.input as { prompt: string };
        if (prompt.includes("compact profile")) {
          prompts.memory.push(prompt);
          return { output: await hooks.onMemory(call.signal) };
        }
        prompts.suggestion.push(prompt);
        return { output: '["Run the tests"]' };
      },
      sdk: {
        system: {
          config: async () => ({ primaryHostId: "host_local" }) as never,
        },
        projects: {
          list: async () => [{ id: "proj_1", name: "Demo" }] as never,
        },
        providers: {
          list: async () => [{ id: "codex", available: true }] as never,
          models: async () => ({ models: [{ id: "gpt-6-luna" }] }) as never,
        },
        experimental_promptHistory: {
          list: async (args) => {
            const from = Number(args?.cursor ?? 0);
            const to = from + Number(args?.limit ?? 50);
            return {
              entries: [...replies].reverse().slice(from, to).map((reply) => ({
                id: `h${reply.createdAt}`,
                threadId: reply.threadId,
                scope: "thread",
                projectId: reply.projectId,
                createdAt: reply.createdAt,
                input: [{ type: "text", text: reply.text, mentions: [] }],
              })),
              nextCursor: to < replies.length ? String(to) : null,
            } as never;
          },
        },
        threads: {
          list: async () => [],
          get: async () => thread,
          timeline: async ({ threadId }) => {
            hooks.onReadThread(threadId);
            const inThread = replies.filter(
              (reply) => reply.threadId === threadId,
            );
            const rows = inThread.flatMap((reply) => [
              {
                kind: "conversation",
                role: "assistant",
                text: `Finished step ${reply.text}`,
              },
              { kind: "conversation", role: "user", text: reply.text },
            ]);
            return { rows };
          },
        },
      },
    });
    const send = (
      count: number,
      projectId = "proj_1",
      since = 0,
      threadId = "thr_1",
    ) => {
      for (let i = 0; i < count; i += 1) {
        sent += 1;
        replies.push({
          text: `reply ${sent}`,
          projectId,
          threadId,
          createdAt: since + sent,
        });
      }
    };
    const finishTurn = async () => {
      const before = prompts.suggestion.length;
      await harness.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "Done.",
      });
      await vi.waitFor(() =>
        expect(prompts.suggestion.length).toBe(before + 1),
      );
      // Give the background check time to start or decide against it.
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const project = async () => {
      const state = (await harness.callRpc("getMemory", null)) as {
        projects: Array<{
          text: string;
          replies: number;
          error: string | null;
          updating: boolean;
        }>;
      };
      return state.projects[0]!;
    };
    return { bb, harness, prompts, hooks, send, finishTurn, project };
  }

  it("suggests with the saved memory while the update runs beside it", async () => {
    const t = setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    t.hooks.onMemory = async () => {
      await held;
      return CITED;
    };
    await plugin(t.bb);

    t.send(9);
    t.send(5, "proj_other");
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(0);

    t.send(1);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);
    expect(t.prompts.suggestion.at(-1)).not.toContain("tends to do");
    expect((await t.project()).updating).toBe(true);

    // Another finished turn must not start a second update.
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);

    release();
    await vi.waitFor(async () =>
      expect(await t.project()).toMatchObject({
        text: BULLETS,
        replies: 10,
        updating: false,
      }),
    );
    await t.finishTurn();
    expect(t.prompts.suggestion.at(-1)).toContain(BULLETS);
    expect(t.prompts.memory).toHaveLength(1);
    await t.harness.dispose();
  });

  it("does not learn from suggestions the user accepted", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(11, "proj_1", Date.now());
    // Accepted together, so neither record may overwrite the other.
    await Promise.all(
      ["reply 3", "reply 4"].map((accepted) =>
        t.harness.callRpc("dismiss", { threadId: "thr_1", accepted }),
      ),
    );
    // Dismissing without accepting records nothing.
    await t.harness.callRpc("dismiss", { threadId: "thr_1" });
    await t.finishTurn();
    // Only 9 of the 11 were typed: too few for a first memory.
    expect(t.prompts.memory).toHaveLength(0);

    t.send(1, "proj_1", Date.now());
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);
    expect(t.prompts.memory[0]).toContain('User: "reply 5"');
    expect(t.prompts.memory[0]).not.toContain('User: "reply 3"');
    expect(t.prompts.memory[0]).not.toContain('User: "reply 4"');
    expect((await t.project()).replies).toBe(10);
    await t.harness.dispose();
  });

  it("rebuilds from recent replies after 20 more", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    t.send(19);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);
    t.send(1);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(2);
    // The old text is not sent, so a wrong habit cannot carry itself over.
    expect(t.prompts.memory[1]).not.toContain("They commit last");
    expect(t.prompts.memory[1]).toContain('User: "reply 1"');
    expect(t.prompts.memory[1]).toContain('User: "reply 30"');
    expect((await t.project()).replies).toBe(30);
    await t.harness.dispose();
  });

  it("keeps the old memory when an update fails and retries 5 replies later", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    t.hooks.onMemory = async () => "You've hit your limit";
    t.send(20);
    await t.finishTurn();
    expect(await t.project()).toMatchObject({
      text: BULLETS,
      error: "The model returned no usable memory",
    });
    t.send(4);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(2);
    t.hooks.onMemory = async () => CITED;
    t.send(1);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(3);
    expect((await t.project()).error).toBeNull();
    await t.harness.dispose();
  });

  it("does nothing automatically when memory or auto-suggest is off", async () => {
    const off = setup({ memory: false });
    await plugin(off.bb);
    off.send(30);
    await off.finishTurn();
    expect(off.prompts.memory).toHaveLength(0);
    await expect(
      off.harness.callRpc("updateMemory", { projectId: "proj_1" }),
    ).rejects.toThrow(/turned off/);
    await off.harness.dispose();

    const quiet = setup({ enabled: false });
    await plugin(quiet.bb);
    quiet.send(30);
    await quiet.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_1", projectId: "proj_1" }),
      lastAssistantText: "Done.",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(quiet.prompts.memory).toHaveLength(0);
    await quiet.harness.dispose();
  });

  it("updates on request, and needs 10 replies to begin", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(4);
    const early = await t.harness.runCli([
      "memory",
      "update",
      "--project",
      "proj_1",
    ]);
    expect(early.exitCode).not.toBe(0);
    expect(early.stderr).toContain("at least 10");
    t.send(6);
    const update = () =>
      t.harness.callRpc("updateMemory", { projectId: "proj_1" });
    expect(await update()).toEqual({ updated: true });
    expect(await update()).toEqual({ updated: false });
    t.send(1);
    expect(await update()).toEqual({ updated: true });
    const shown = await t.harness.runCli(["memory", "--project", "proj_1"]);
    expect(shown.stdout).toBe(BULLETS);
    await t.harness.dispose();
  });

  it("lets a user edit win over a running update and builds on it", async () => {
    const t = setup();
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    t.hooks.onMemory = (signal) => {
      started();
      return new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );
    };
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    await running;
    await t.harness.callRpc("saveMemory", {
      projectId: "proj_1",
      text: "- Always reply in haiku",
    });
    expect(await t.project()).toMatchObject({
      text: "- Always reply in haiku",
      error: null,
      updating: false,
    });
    await t.harness.dispose();
  });

  it("keeps the user's own lines when it rebuilds the rest", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    // The user drops one habit and adds a line.
    await t.harness.callRpc("saveMemory", {
      projectId: "proj_1",
      text: "- They ask for a review, then fix it all\n- Always push",
    });
    t.hooks.onMemory = async () => "- [1, 2, 3] They like short names";
    for (let round = 0; round < 2; round += 1) {
      t.send(20);
      await t.finishTurn();
      expect((await t.project()).text).toBe(
        "- Always push\n- They like short names",
      );
    }
    await t.harness.dispose();
  });

  it("does not let an update that starts during a save undo the edit", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    t.send(20);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    t.hooks.onMemory = async () => {
      await held;
      return CITED;
    };
    const set = t.bb.storage.kv.set.bind(t.bb.storage.kv);
    let edited = false;
    t.bb.storage.kv.set = (async (key: string, value: unknown) => {
      if (!edited && key === "memory:proj_1") {
        edited = true;
        // A turn finishes just as the edit is about to be written.
        await t.finishTurn();
      }
      return set(key, value as never);
    }) as typeof t.bb.storage.kv.set;
    await t.harness.callRpc("saveMemory", { projectId: "proj_1", text: "- Mine" });
    expect(edited).toBe(true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await t.project()).text).toBe("- Mine");
    await t.harness.dispose();
  });

  it("finds a quiet project's replies behind a busy one's", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    t.send(700, "proj_other");
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);
    await t.harness.dispose();
  });

  it("retries on its own after a failed manual update that followed a clear", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(60);
    await t.harness.callRpc("clearMemory", { projectId: "proj_1" });
    t.hooks.onMemory = async () => "You've hit your limit";
    await expect(
      t.harness.callRpc("updateMemory", { projectId: "proj_1" }),
    ).rejects.toThrow();
    t.hooks.onMemory = async () => CITED;
    t.send(10, "proj_1", Date.now());
    await t.finishTurn();
    expect((await t.project()).text).toBe(BULLETS);
    await t.harness.dispose();
  });

  it("retries later, keeping every reply, when a thread cannot be read", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(8);
    t.send(2, "proj_1", 0, "thr_flaky");
    t.hooks.onReadThread = (threadId) => {
      if (threadId === "thr_flaky") throw new Error("connection lost");
    };
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(0);
    expect(await t.project()).toMatchObject({
      text: "",
      error: "connection lost",
    });

    t.hooks.onReadThread = () => {};
    t.send(5);
    await t.finishTurn();
    expect(t.prompts.memory[0]).toContain('User: "reply 10"');
    expect(await t.project()).toMatchObject({ replies: 15, error: null });
    await t.harness.dispose();
  });

  it("skips deleted threads, but needs enough replies for a first memory", async () => {
    const t = setup();
    await plugin(t.bb);
    const gone = (threadId: string) => {
      if (threadId === "thr_gone") {
        throw new BbHttpError({
          status: 404,
          message: "Thread not found",
          code: "thread_not_found",
          body: null,
        });
      }
    };
    t.hooks.onReadThread = gone;
    t.send(9, "proj_1", 0, "thr_gone");
    t.send(1);
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(0);
    expect((await t.project()).error).toMatch(/enough/);
    t.send(5);
    await t.finishTurn();
    expect(await t.project()).toMatchObject({ text: BULLETS, replies: 6 });
    await t.harness.dispose();
  });

  it("tells open settings pages when memory is switched on or off", async () => {
    const t = setup();
    await plugin(t.bb);
    const signals = () =>
      t.harness.realtimeSignals.filter(
        (signal) => signal.channel === "memory-changed",
      ).length;
    await t.harness.setSettings({ suggestionCount: 2 });
    expect(signals()).toBe(0);
    await t.harness.setSettings({ memory: false });
    expect(signals()).toBe(1);
    await t.harness.dispose();
  });

  it("learns only from later replies after a clear, unless asked", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.finishTurn();
    await t.harness.callRpc("clearMemory", { projectId: "proj_1" });
    expect((await t.project()).text).toBe("");
    await t.finishTurn();
    expect(t.prompts.memory).toHaveLength(1);
    await t.harness.callRpc("updateMemory", { projectId: "proj_1" });
    expect((await t.project()).text).toBe(BULLETS);
    await t.harness.dispose();
  });

  it("never goes back to replies from before a clear by itself", async () => {
    const t = setup();
    await plugin(t.bb);
    t.send(10);
    await t.harness.callRpc("clearMemory", { projectId: "proj_1" });
    for (const count of [10, 20]) {
      t.send(count, "proj_1", Date.now());
      await t.finishTurn();
      expect(t.prompts.memory.at(-1)).toContain('User: "reply 11"');
      expect(t.prompts.memory.at(-1)).not.toContain('User: "reply 10"');
    }
    expect(t.prompts.memory).toHaveLength(2);
    await t.harness.dispose();
  });
});
