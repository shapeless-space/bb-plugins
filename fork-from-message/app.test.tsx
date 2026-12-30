// @vitest-environment jsdom
import { cleanup, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

const loadApp = () => loadPluginApp(() => import("./app.js"));

const userMessage = {
  id: "m",
  threadId: "t",
  role: "user",
  text: "Try again",
  sourceSeqEnd: 21,
  experimental_messageSeq: 21,
  experimental_settled: true,
  experimental_attachments: [],
  experimental_imageUrls: [],
};

async function getAction() {
  const app = await loadApp();
  return app.messageActions.find(({ id }) => id === "fork")!;
}

async function getItem(input: object) {
  const action = await getAction();
  return action.experimental_item!({
    composer: { scope: { kind: "thread" }, selection: null },
    requestEdit: null,
    data: "any-turn",
    message: userMessage,
    ...input,
  } as never);
}

describe("fork action", () => {
  it("shows on settled user and assistant messages", async () => {
    expect(await getItem({})).toMatchObject({ label: "Fork from this message" });
    const assistant = { ...userMessage, role: "assistant" };
    expect(await getItem({ message: assistant })).not.toBeNull();
    expect(await getItem({ message: assistant, data: "last-turn" })).not.toBeNull();
  });

  it("hides where BB cannot fork", async () => {
    expect(await getItem({ data: "none" })).toBeNull();
    expect(await getItem({ composer: null })).toBeNull();
    expect(await getItem({ data: "last-turn" })).toBeNull();
    expect(
      await getItem({ message: { ...userMessage, experimental_settled: false } }),
    ).toBeNull();
    expect(
      await getItem({ message: { ...userMessage, sourceSeqEnd: 22 } }),
    ).toBeNull();
  });

});

describe("fork support", () => {
  const ready = { environmentId: "e", archivedAt: null, providerId: "codex" };
  const both = { supportsFork: true, supportsSessionRewind: true };

  async function support(
    thread: object | null,
    capabilities: object,
    status = "ready",
  ) {
    const useData = (await getAction()).experimental_useData!;
    const slot = renderSlot(
      { component: () => <output>{String(useData({ threadId: "t" }))}</output> },
      {},
      {
        threads: { t: { status: thread ? "ready" : "loading", thread } as never },
        providers: {
          status: status as "ready",
          providers:
            status === "ready" ? [{ id: "codex", capabilities } as never] : [],
        },
      },
    );
    return slot.container.querySelector("output")!.textContent;
  }

  it("follows the provider's capabilities", async () => {
    expect(await support(ready, both)).toBe("any-turn");
    expect(
      await support(ready, { ...both, supportsSessionRewind: false }),
    ).toBe("last-turn");
    expect(await support(ready, { ...both, supportsFork: false })).toBe("none");
  });

  it("is off for threads BB cannot fork, and while loading", async () => {
    expect(await support({ ...ready, archivedAt: 1 }, both)).toBe("none");
    expect(await support({ ...ready, environmentId: null }, both)).toBe("none");
    expect(await support({ ...ready, providerId: "gone" }, both)).toBe("none");
    expect(await support(null, both)).toBe("none");
    expect(await support(ready, both, "loading")).toBe("none");
  });
});

const turn = {
  seq: 2,
  type: "turn/started",
  scope: { kind: "turn", turnId: "a" },
  data: { providerThreadId: "s" },
};

/** Clicks the action on `userMessage` in a thread holding `turns`. */
async function clickFork(
  forkId: string,
  {
    turns = [turn],
    mentions = [] as object[],
    text = "Try again" as unknown,
    composer = { scope: { kind: "thread" }, selection: null } as object,
    threads = {} as object,
  } = {},
) {
  const navigate = { toThread: vi.fn(), toCompose: vi.fn() };
  const fork = vi.fn(async (_args: object) => ({ id: forkId }));
  const item = await getItem({
    navigate,
    composer,
    message: { ...userMessage, text },
    sdk: {
      threads: {
        get: async () => ({
          id: "t",
          projectId: "p",
          environmentId: "e",
          pinnedAt: null,
          sourceThreadId: null,
        }),
        defaultExecutionOptions: async () => ({ permissionMode: "auto" }),
        message: async () => ({
          message: {
            role: "user",
            text,
            mentions,
            turnRequest: { isGrouped: false },
          },
        }),
        events: { list: async () => turns },
        fork,
        ...threads,
      },
    },
  });
  await item!.run({ invokedFrom: "button", confirm() {} });
  return { ...navigate, fork };
}

async function renderReceiver(scope: object, text = "") {
  const app = await loadApp();
  const banner = app.composerCustomizations[0]!.banners![0]!;
  return renderSlot(banner, {}, { composer: { scope, text } as never });
}
const threadScope = (threadId: string) => ({
  kind: "thread",
  threadId,
  projectId: "p",
  environmentId: "e",
});

describe("draft handoff", () => {
  it("opens the fork and fills only its composer, once", async () => {
    const navigate = await clickFork("forked");
    expect(navigate.toThread).toHaveBeenCalledExactlyOnceWith("forked");
    const other = await renderReceiver(threadScope("unrelated"));
    const target = await renderReceiver(threadScope("forked"));
    await waitFor(() =>
      expect(target.inspection.composer.text).toBe("Try again"),
    );
    expect(other.inspection.composer.text).toBe("");
    target.unmount();
    const again = await renderReceiver(threadScope("forked"));
    expect(again.inspection.composer.text).toBe("");
  });

  it("adds the first message below a New thread draft", async () => {
    const navigate = await clickFork("unused", { turns: [] });
    expect(navigate.toThread).not.toHaveBeenCalled();
    expect(navigate.toCompose).toHaveBeenCalledExactlyOnceWith({
      projectId: "p",
      focusPrompt: true,
    });
    const slot = await renderReceiver(
      { kind: "new-thread", projectId: "p" },
      "My draft",
    );
    await waitFor(() =>
      expect(slot.inspection.composer.text).toBe("My draft\n\nTry again"),
    );
  });

  it("falls back to plain text when BB rejects the draft", async () => {
    const resource = { kind: "thread", label: "Try", threadId: "x" };
    // Overlapping ranges are invalid.
    await clickFork("rejected", {
      mentions: [
        { start: 0, end: 5, resource },
        { start: 2, end: 7, resource },
      ],
    });
    const slot = await renderReceiver(threadScope("rejected"));
    await waitFor(() =>
      expect(slot.inspection.composer.text).toBe("Try again"),
    );
    expect(slot.inspection.experimental_errorToasts).toMatchObject([
      { fallbackMessage: "Restored only the text of your message" },
    ]);
  });

  it("keeps the draft for later when the composer takes nothing", async () => {
    let broken = true;
    const text = {
      toString() {
        if (broken) throw new Error("composer unavailable");
        return "Try again";
      },
    };
    await clickFork("later", { text });
    const failed = await renderReceiver(threadScope("later"));
    await waitFor(() =>
      expect(failed.inspection.experimental_errorToasts).toMatchObject([
        { fallbackMessage: "Could not put your message in the composer" },
      ]),
    );
    expect(failed.inspection.composer.text).toBe("");
    failed.unmount();
    broken = false;
    const retried = await renderReceiver(threadScope("later"));
    await waitFor(() =>
      expect(retried.inspection.composer.text).toBe("Try again"),
    );
  });
});

describe("settings", () => {
  const selection = { permissionMode: "accept-edits", model: "picked" };

  it("uses the pickers of the thread, not of a queued message", async () => {
    const update = async () => ({});
    const own = await clickFork("own", {
      composer: { scope: { kind: "thread" }, selection },
      threads: { update },
    });
    expect(own.fork.mock.calls[0]![0]).toMatchObject({
      permissionMode: "accept-edits",
    });
    const queued = await clickFork("queued", {
      composer: { scope: { kind: "queued-message" }, selection },
    });
    expect(queued.fork.mock.calls[0]![0]).toMatchObject({
      permissionMode: "auto",
    });
  });

  it("opens the fork and says so when settings were not kept", async () => {
    // Rendering turns on the test kit's toast recorder.
    const slot = await renderReceiver(threadScope("unrelated"));
    const { toThread } = await clickFork("partial", {
      composer: { scope: { kind: "thread" }, selection },
      threads: { update: async () => Promise.reject(new Error("offline")) },
    });
    expect(toThread).toHaveBeenCalledExactlyOnceWith("partial");
    expect(slot.inspection.experimental_errorToasts).toMatchObject([
      { fallbackMessage: "Forked, but check the settings of the new thread" },
    ]);
  });
});
