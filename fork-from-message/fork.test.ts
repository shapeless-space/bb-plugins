import type { ThreadChatMessageReference } from "@get-bb/plugin-sdk/app";
import { describe, expect, it, vi } from "vitest";
import { appendDraft, forkFromMessage } from "./fork";

type ThreadFixture = {
  sourceThreadId?: string;
  originKind?: "fork";
  archivedAt?: number;
  pinnedAt?: number;
  sectionId?: string;
  environmentId?: string;
  turns: ReturnType<typeof started>[];
};

const started = (seq: number, turnId: string, parentToolCallId?: string) => ({
  seq,
  type: "turn/started" as const,
  scope: { kind: "turn" as const, turnId },
  data: {
    providerThreadId: "session",
    ...(parentToolCallId ? { parentToolCallId } : {}),
  },
});

const httpError = (status: number, code: string) =>
  Object.assign(new Error(code), { status, code });

function fakeSdk(
  threads: Record<string, ThreadFixture>,
  row: object = {},
  overrides: object = {},
) {
  const find = (threadId: string) => {
    const thread = threads[threadId];
    if (!thread) throw httpError(404, "thread_not_found");
    return thread;
  };
  const fork = vi.fn(async (_args: object) => ({ id: "fork" }));
  const update = vi.fn(async (_args: object) => ({}));
  const pin = vi.fn(async (_args: object) => ({}));
  const unpin = vi.fn(async (_args: object) => ({}));
  const sdk = {
    threads: {
      fork,
      update,
      pin,
      unpin,
      get: async ({ threadId }: { threadId: string }) => {
        const thread = find(threadId);
        return {
          id: threadId,
          title: `Title of ${threadId}`,
          projectId: "project",
          environmentId: thread.environmentId ?? "env",
          archivedAt: thread.archivedAt ?? null,
          pinnedAt: thread.pinnedAt ?? null,
          sectionId: thread.sectionId ?? null,
          originKind: thread.originKind ?? null,
          sourceThreadId: thread.sourceThreadId ?? null,
        };
      },
      defaultExecutionOptions: async ({ threadId }: { threadId: string }) => ({
        permissionMode: threadId === "t" ? "accept-edits" : "full",
        model: `model-${threadId}`,
        reasoningLevel: "high",
      }),
      message: async () => ({
        message: {
          role: "user",
          text: "Try again",
          mentions: [],
          turnRequest: { isGrouped: false },
          ...row,
        },
      }),
      events: {
        list: async (args: {
          threadId: string;
          beforeSeq?: number;
          limit: number;
        }) =>
          find(args.threadId)
            .turns.filter(({ seq }) => seq < (args.beforeSeq ?? Infinity))
            .sort((a, b) => b.seq - a.seq)
            .slice(0, args.limit),
      },
      ...overrides,
    },
  };
  return { sdk: sdk as never, fork, update, pin, unpin };
}

function message(
  overrides: Partial<ThreadChatMessageReference>,
): ThreadChatMessageReference {
  return {
    id: "m",
    threadId: "t",
    role: "user",
    text: "Try again",
    sourceSeqEnd: 21,
    experimental_messageSeq: 21,
    experimental_settled: true,
    experimental_attachments: [],
    experimental_imageUrls: [],
    ...overrides,
  };
}

const twoTurns = [started(2, "a"), started(22, "b")];

describe("forkFromMessage", () => {
  it("forks before a user message and returns it as the draft", async () => {
    const { sdk, fork, update, pin, unpin } = fakeSdk({ t: { turns: twoTurns } });
    expect(await forkFromMessage(sdk, message({}))).toEqual({
      kind: "forked",
      threadId: "fork",
      draft: { text: "Try again", mentions: [], attachments: [] },
    });
    expect(fork).toHaveBeenCalledExactlyOnceWith({
      sourceThreadId: "t",
      sourceSeqEnd: 2,
      origin: "app",
      permissionMode: "accept-edits",
    });
    expect(update).not.toHaveBeenCalled();
    expect(pin).not.toHaveBeenCalled();
    expect(unpin).not.toHaveBeenCalled();
  });

  it("forks after an assistant message's own turn, without a draft", async () => {
    const { sdk, fork } = fakeSdk({ t: { turns: twoTurns } });
    const result = await forkFromMessage(
      sdk,
      message({ role: "assistant", sourceSeqEnd: 30 }),
    );
    expect(result).toMatchObject({ kind: "forked", draft: null });
    expect(fork.mock.calls[0]![0]).toMatchObject({ sourceSeqEnd: 22 });
  });

  it("returns only a draft for the first message", async () => {
    const { sdk, fork } = fakeSdk({ t: { turns: twoTurns } });
    expect(
      await forkFromMessage(
        sdk,
        message({ sourceSeqEnd: 1, experimental_messageSeq: 1 }),
      ),
    ).toMatchObject({ kind: "empty", projectId: "project" });
    expect(fork).not.toHaveBeenCalled();
  });

  it("skips subagent turns, across pages", async () => {
    const nested = Array.from({ length: 150 }, (_, i) =>
      started(3 + i, `n${i}`, "call"),
    );
    const { sdk, fork } = fakeSdk({
      t: { turns: [started(2, "a"), ...nested] },
    });
    await forkFromMessage(
      sdk,
      message({ sourceSeqEnd: 201, experimental_messageSeq: 201 }),
    );
    expect(fork.mock.calls[0]![0]).toMatchObject({ sourceSeqEnd: 2 });
  });

  it("follows copied history through forks of forks", async () => {
    const { sdk, fork, update } = fakeSdk({
      t: {
        sourceThreadId: "parent",
        environmentId: "env-t",
        turns: [started(5, "a")],
      },
      parent: {
        sourceThreadId: "root",
        turns: [started(3, "a")],
      },
      root: { turns: twoTurns },
    });
    await forkFromMessage(
      sdk,
      message({ sourceSeqEnd: 10, experimental_messageSeq: 10 }),
    );
    expect(fork).toHaveBeenCalledExactlyOnceWith({
      sourceThreadId: "root",
      sourceSeqEnd: 2,
      origin: "app",
      permissionMode: "accept-edits",
      environment: { type: "reuse", environmentId: "env-t" },
    });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      threadId: "fork",
      model: "model-t",
      reasoningLevel: "high",
      sectionId: null,
    });
  });

  it.each([["root"], ["deleted"]])(
    "forks a fork's own turns directly when its source is %s",
    async (sourceThreadId) => {
      const { sdk, fork } = fakeSdk({
        t: { sourceThreadId, turns: [started(5, "a"), started(11, "own")] },
        root: { turns: twoTurns },
      });
      await forkFromMessage(sdk, message({}));
      expect(fork).toHaveBeenCalledExactlyOnceWith({
        sourceThreadId: "t",
        sourceSeqEnd: 11,
        origin: "app",
        permissionMode: "accept-edits",
      });
    },
  );

  describe("history copied from another thread", () => {
    const copied = {
      originKind: "fork" as const,
      sourceThreadId: "root",
      turns: [started(5, "a")],
    };
    const run = (sdk: never) =>
      forkFromMessage(
        sdk,
        message({ sourceSeqEnd: 10, experimental_messageSeq: 10 }),
      );
    const refuse = async () => {
      throw httpError(400, "fork_source_session_unavailable");
    };

    it("does not fork with unknown permissions", async () => {
      const { sdk, fork } = fakeSdk(
        { t: copied, root: { turns: twoTurns } },
        {},
        { defaultExecutionOptions: async () => null },
      );
      await expect(run(sdk)).rejects.toThrow("no saved permission mode");
      expect(fork).not.toHaveBeenCalled();
    });

    it("keeps the section and pin of the thread on screen", async () => {
      const pinned = fakeSdk({
        t: { ...copied, sectionId: "mine", pinnedAt: 1 },
        root: { sectionId: "other", turns: twoTurns },
      });
      await run(pinned.sdk);
      expect(pinned.update.mock.calls[0]![0]).toMatchObject({
        sectionId: "mine",
      });
      expect(pinned.pin).toHaveBeenCalledExactlyOnceWith({ threadId: "fork" });
      expect(pinned.unpin).not.toHaveBeenCalled();

      const unpinned = fakeSdk({
        t: copied,
        root: { sectionId: "other", pinnedAt: 1, turns: twoTurns },
      });
      await run(unpinned.sdk);
      expect(unpinned.update.mock.calls[0]![0]).toMatchObject({
        sectionId: null,
      });
      expect(unpinned.unpin).toHaveBeenCalledExactlyOnceWith({
        threadId: "fork",
      });
      expect(unpinned.pin).not.toHaveBeenCalled();
    });

    it("still returns the fork when its settings cannot be set", async () => {
      const settingsError = new Error("offline");
      const { sdk } = fakeSdk(
        { t: copied, root: { turns: twoTurns } },
        {},
        { update: async () => Promise.reject(settingsError) },
      );
      expect(await run(sdk)).toMatchObject({ threadId: "fork", settingsError });
    });

    it("names the archived thread that owns it", async () => {
      const { sdk, fork } = fakeSdk({
        t: copied,
        root: { archivedAt: 1, turns: twoTurns },
      });
      await expect(run(sdk)).rejects.toThrow(
        "archived thread “Title of root”",
      );
      expect(fork).not.toHaveBeenCalled();
    });

    it("ignores an archived source for the fork's own turns", async () => {
      const { sdk, fork } = fakeSdk({
        t: { sourceThreadId: "root", turns: [started(5, "own")] },
        root: { archivedAt: 1, turns: twoTurns },
      });
      await run(sdk);
      expect(fork).toHaveBeenCalledOnce();
    });

    it.each([
      ["deleted", { t: copied }],
      ["purged", { t: { ...copied, sourceThreadId: undefined } }],
      ["edited", { t: copied, root: { turns: [started(2, "rerun")] } }],
    ])("explains a source thread that was %s", async (_, threads) => {
      const { sdk } = fakeSdk(threads, {}, { fork: refuse });
      await expect(run(sdk)).rejects.toThrow("since edited or deleted");
    });

    it("passes other failures through", async () => {
      const offline = async () => {
        throw new Error("offline");
      };
      const { sdk } = fakeSdk({ t: copied }, {}, { get: offline });
      await expect(run(sdk)).rejects.toThrow("offline");
      const own = fakeSdk({ t: { turns: twoTurns } }, {}, { fork: refuse });
      await expect(run(own.sdk)).rejects.toThrow(
        "fork_source_session_unavailable",
      );
    });
  });

  it("prefers what the pickers show over the last settings sent", async () => {
    const selection = {
      permissionMode: "auto" as const,
      model: "picked",
      reasoningLevel: "low" as const,
    };
    const { sdk, fork, update } = fakeSdk({ t: { turns: twoTurns } });
    await forkFromMessage(sdk, message({}), selection);
    expect(fork.mock.calls[0]![0]).toMatchObject({ permissionMode: "auto" });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      threadId: "fork",
      model: "picked",
      reasoningLevel: "low",
    });
  });

  it("refuses a grouped message instead of dropping the others", async () => {
    const { sdk, fork } = fakeSdk(
      { t: { turns: twoTurns } },
      { turnRequest: { isGrouped: true } },
    );
    await expect(forkFromMessage(sdk, message({}))).rejects.toThrow(
      "sent together with other messages",
    );
    expect(fork).not.toHaveBeenCalled();
  });

  it("records which project owns uploaded attachments", async () => {
    const upload = { type: "localFile" as const, path: "a.txt", name: "a.txt" };
    const onHost = { ...upload, path: "/a.txt", hostId: "host" };
    const elsewhere = { ...upload, path: "b.txt", sourceProjectId: "other" };
    const { sdk } = fakeSdk({ t: { turns: twoTurns } });
    expect(
      await forkFromMessage(
        sdk,
        message({ experimental_attachments: [upload, onHost, elsewhere] }),
      ),
    ).toMatchObject({
      draft: {
        attachments: [
          { ...upload, sourceProjectId: "project" },
          onHost,
          elsewhere,
        ],
      },
    });
  });

  it("keeps mentions, and only while their ranges fit the text", async () => {
    const mentions = [
      { start: 0, end: 3, resource: { kind: "thread", label: "Try", threadId: "x" } },
      { start: 4, end: 9, resource: { kind: "plugin", label: "again", pluginId: "p", itemId: "i" } },
    ];
    const threads = { t: { turns: twoTurns } };
    expect(
      await forkFromMessage(fakeSdk(threads, { mentions }).sdk, message({})),
    ).toMatchObject({
      draft: {
        mentions: [{ kind: "thread", from: 0, to: 3, label: "Try", threadId: "x" }],
      },
    });
    expect(
      await forkFromMessage(
        fakeSdk(threads, { mentions, text: "Another message" }).sdk,
        message({}),
      ),
    ).toMatchObject({ draft: { mentions: [] } });
  });
});

describe("appendDraft", () => {
  it("keeps existing text and shifts mention ranges", () => {
    const file = { type: "localFile" as const, path: "/a", name: "a" };
    const mention = { kind: "thread" as const, threadId: "x", label: "Try", from: 0, to: 3 };
    expect(
      appendDraft(
        { text: "Hi", mentions: [], attachments: [file] },
        { text: "Try", mentions: [mention], attachments: [file] },
      ),
    ).toEqual({
      text: "Hi\n\nTry",
      mentions: [{ ...mention, from: 4, to: 7 }],
      attachments: [file],
    });
  });
});
