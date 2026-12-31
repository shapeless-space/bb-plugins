// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const SAMPLE_CURATED = [
  {
    providerId: "codex",
    providerName: "Codex",
    providerAvailable: true,
    model: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    description: "Fast and affordable model for quick suggestions.",
    reasoningLevel: "low",
    serviceTier: "fast",
    recommended: true,
  },
  {
    providerId: "claude-code",
    providerName: "Claude Code",
    providerAvailable: true,
    model: "claude-haiku-5-5",
    displayName: "Haiku 5.5",
    description: "Fastest Claude model for quick replies.",
    reasoningLevel: "low",
    recommended: true,
  },
];

describe("next-message frontend app", () => {
  it("registers settingsSection, composer banner, plusMenu action, and composer command", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    expect(
      app.settingsSections.some((section) => section.id === "provider-model"),
    ).toBe(true);
    const customization = app.composerCustomizations.find(
      (item) => item.id === "next-message-composer",
    );
    expect(customization).toBeDefined();
    expect(
      customization?.banners?.some((b) => b.id === "next-message-suggestions"),
    ).toBe(true);
    expect(
      customization?.plusMenu?.some((p) => p.id === "suggest-next-message"),
    ).toBe(true);
    expect(
      app.composerCommands.some((cmd) => cmd.id === "accept-next-message"),
    ).toBe(true);
  });

  it("renders Codex Luna and Claude Haiku cards in settingsSection and saves on click", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const section = app.settingsSections.find(
      (item) => item.id === "provider-model",
    );
    expect(section).toBeDefined();

    const setModelMock = vi.fn(() => ({
      enabled: true,
      providerId: "claude-code",
      model: "claude-haiku-5-5",
      reasoningLevel: "low",
      serviceTier: "",
      suggestionCount: 3,
      clickBehavior: "send" as const,
      maxContextMessages: 8,
      curatedModels: SAMPLE_CURATED,
    }));

    const slot = renderSlot(section!, {}, {
      rpc: {
        getConfig: () => ({
          enabled: true,
          providerId: "codex",
          model: "gpt-6-luna",
          reasoningLevel: "low",
          serviceTier: "fast",
          suggestionCount: 3,
          clickBehavior: "send" as const,
          maxContextMessages: 8,
          curatedModels: SAMPLE_CURATED,
        }),
        setModelSelection: setModelMock,
      },
    });

    await slot.findByText("GPT-6-Luna");
    const haikuCard = await slot.findByText("Haiku 5.5");
    fireEvent.click(haikuCard);

    await waitFor(() => {
      expect(setModelMock).toHaveBeenCalledWith({
        providerId: "claude-code",
        model: "claude-haiku-5-5",
        reasoningLevel: "low",
      });
    });
  });

  it("keeps zero flow height (no chatbox jump) when typing, clearing, and dismissing", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const dismissMock = vi.fn(() => ({ ok: true as const }));

    const slot = renderSlot(banner, {}, {
      composer: {
        scope: {
          kind: "thread",
          threadId: "thr_no_jump",
          projectId: "proj_1",
          environmentId: "env_1",
        },
        text: "",
        isRunning: false,
      },
      rpc: {
        getSuggestions: () => ({
          threadId: "thr_no_jump",
          status: "ready",
          suggestions: ["Run the tests"],
          generatedAt: 1000,
          providerId: "codex",
          model: "gpt-6-luna",
          error: null,
          clickBehavior: "send",
          enabled: true,
        }),
        dismiss: dismissMock,
      },
    });

    // Zero-height anchor is always present and invariant
    const anchor = slot.getByTestId("next-message-anchor");
    expect(anchor.className).toContain("h-0");
    expect(anchor.className).toContain("overflow-visible");

    // Visible when composer is empty
    const floating = await slot.findByTestId("next-message-floating");
    expect(floating.getAttribute("aria-hidden")).toBe("false");
    expect(floating.className).toContain("opacity-100");
    expect(floating.className).toContain("absolute");

    // Start typing a custom message -> hides smoothly without removing h-0 anchor
    await slot.behavior.setComposerText("H");
    expect(slot.getByTestId("next-message-anchor").className).toContain("h-0");
    expect(
      slot.getByTestId("next-message-floating").getAttribute("aria-hidden"),
    ).toBe("true");
    expect(slot.getByTestId("next-message-floating").className).toContain(
      "opacity-0",
    );

    // Clear draft back to empty -> fades back in with zero flow height change
    await slot.behavior.setComposerText("");
    expect(
      slot.getByTestId("next-message-floating").getAttribute("aria-hidden"),
    ).toBe("false");
    expect(slot.getByTestId("next-message-floating").className).toContain(
      "opacity-100",
    );

    // Dismiss removes floating pill while anchor stays h-0
    fireEvent.click(slot.getByLabelText("Dismiss suggestion"));
    await waitFor(() => {
      expect(slot.queryByTestId("next-message-floating")).toBeNull();
    });
    expect(slot.getByTestId("next-message-anchor").className).toContain("h-0");
    expect(dismissMock).toHaveBeenCalledWith({ threadId: "thr_no_jump" });
  });

  it("shows an error when a requested suggestion fails", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const customization = app.composerCustomizations[0]!;
    // Rendering the banner turns on the test kit's toast recorder.
    const slot = renderSlot(customization.banners![0]!, {}, {});
    const run = (result: object) =>
      customization.plusMenu![0]!.run({
        composer: { scope: { kind: "thread", threadId: "thr_1" } },
        sdk: { plugins: { callRpc: async () => result } },
      } as never);

    await run({ status: "ready", error: null });
    expect(slot.inspection.experimental_errorToasts).toHaveLength(0);
    await run({ status: "error", error: "Quota reached" });
    expect(slot.inspection.experimental_errorToasts).toHaveLength(1);
    expect(slot.inspection.experimental_errorToasts[0]!.error).toEqual(
      new Error("Quota reached"),
    );
  });

  it("cycles suggestions and sends on click in send mode", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const dismissMock = vi.fn(() => ({ ok: true as const }));

    const slot = renderSlot(banner, {}, {
      composer: {
        scope: {
          kind: "thread",
          threadId: "thr_1",
          projectId: "proj_1",
          environmentId: "env_1",
        },
        text: "",
        isRunning: false,
      },
      rpc: {
        getSuggestions: () => ({
          threadId: "thr_1",
          status: "ready",
          suggestions: ["Run the tests", "Commit this change"],
          generatedAt: 1000,
          providerId: "codex",
          model: "gpt-6-luna",
          error: null,
          clickBehavior: "send",
          enabled: true,
        }),
        dismiss: dismissMock,
      },
    });

    const cycleBtn = await slot.findByLabelText("Next suggestion");
    expect(cycleBtn.title).toContain("1 of 2");
    fireEvent.click(cycleBtn);
    await slot.findByText("Commit this change");
    fireEvent.click(slot.getByLabelText("Previous suggestion"));
    await slot.findByText("Run the tests");
    // Previous from the first suggestion wraps to the last.
    fireEvent.click(slot.getByLabelText("Previous suggestion"));
    await slot.findByText("Commit this change");

    fireEvent.click(await slot.findByText("Commit this change"));

    await waitFor(() => {
      expect(slot.inspection.composer.submits).toHaveLength(1);
    });
    expect(dismissMock).toHaveBeenCalledWith({
      threadId: "thr_1",
      accepted: "Commit this change",
    });
  });

  it("exposes the visible suggestion through rebindable commands", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const banner = app.composerCustomizations[0]!.banners![0]!;
    const command = (id: string) =>
      app.composerCommands.find((item) => item.id === id)!;
    expect(command("next-suggestion").defaultShortcut).toMatchObject({
      key: "]",
      alt: true,
    });
    expect(command("previous-suggestion").defaultShortcut).toMatchObject({
      key: "[",
      alt: true,
    });

    const scope = {
      kind: "thread" as const,
      threadId: "thr_keys",
      projectId: "proj_1",
      environmentId: "env_1",
    };
    const context = (isEmpty = true, threadId = scope.threadId) =>
      ({
        composer: { scope: { ...scope, threadId }, isRunning: false, isEmpty },
      }) as never;
    const dismissMock = vi.fn(() => ({ ok: true as const }));
    const slot = renderSlot(banner, {}, {
      composer: { scope, text: "", isRunning: false },
      experimental_commandShortcuts: {
        "next-suggestion": { label: "⌘J", ariaKeyshortcuts: "Meta+J" },
      },
      rpc: {
        getSuggestions: () => ({
          threadId: "thr_keys",
          status: "ready",
          suggestions: ["Run the tests", "Commit this change"],
          generatedAt: 1000,
          providerId: "codex",
          model: "gpt-6-luna",
          error: null,
          clickBehavior: "send",
          enabled: true,
        }),
        dismiss: dismissMock,
      },
    });
    await slot.findByText("Run the tests");

    // Tooltips follow the user's binding, and omit an unbound one.
    expect(slot.getByLabelText("Next suggestion").title).toContain("(⌘J)");
    expect(slot.getByLabelText("Previous suggestion").title).not.toContain("(");

    // Unavailable with a draft or in another thread, so the key types normally.
    expect(command("next-suggestion").isAvailable!(context())).toBe(true);
    expect(command("next-suggestion").isAvailable!(context(false))).toBe(false);
    expect(
      command("next-suggestion").isAvailable!(context(true, "thr_other")),
    ).toBe(false);

    await command("next-suggestion").run(context());
    await slot.findByText("Commit this change");
    await command("previous-suggestion").run(context());
    await slot.findByText("Run the tests");
    await command("next-suggestion").run(context());
    await slot.findByText("Commit this change");

    // Accepts the suggestion shown, not the first one.
    await command("accept-next-message-alternate").run(context());
    await waitFor(() => {
      expect(slot.inspection.composer.text).toBe("Commit this change");
    });
    expect(slot.inspection.composer.submits).toHaveLength(0);
    expect(dismissMock).toHaveBeenCalledWith({
      threadId: "thr_keys",
      accepted: "Commit this change",
    });
    expect(command("dismiss-suggestion").isAvailable!(context())).toBe(false);
  });

  it("fills composer without sending on Shift+click in send mode", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const banner = app.composerCustomizations[0]!.banners![0]!;

    const slot = renderSlot(banner, {}, {
      composer: {
        scope: {
          kind: "thread",
          threadId: "thr_fill",
          projectId: "proj_1",
          environmentId: "env_1",
        },
        text: "",
        isRunning: false,
      },
      rpc: {
        getSuggestions: () => ({
          threadId: "thr_fill",
          status: "ready",
          suggestions: ["Explain the diff"],
          generatedAt: 1000,
          providerId: "claude-code",
          model: "claude-haiku-5-5",
          error: null,
          clickBehavior: "send",
          enabled: true,
        }),
        dismiss: () => ({ ok: true as const }),
      },
    });

    fireEvent.click(await slot.findByText("Explain the diff"), {
      shiftKey: true,
    });

    await waitFor(() => {
      expect(slot.inspection.composer.text).toBe("Explain the diff");
    });
    expect(slot.inspection.composer.submits).toHaveLength(0);
    expect(slot.inspection.composer.focusCount).toBeGreaterThanOrEqual(1);
  });

  it("ignores stale RPC responses after switching threads", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const banner = app.composerCustomizations[0]!.banners![0]!;

    let resolveOld!: (value: unknown) => void;
    const oldPromise = new Promise((resolve) => {
      resolveOld = resolve;
    });

    const slot = renderSlot(banner, {}, {
      composer: {
        scope: {
          kind: "thread",
          threadId: "thr_old",
          projectId: "proj_1",
          environmentId: "env_1",
        },
        text: "",
        isRunning: false,
      },
      rpc: {
        getSuggestions: ({ threadId }: { threadId: string }) => {
          if (threadId === "thr_old") {
            return oldPromise as never;
          }
          return {
            threadId: "thr_new",
            status: "ready",
            suggestions: ["New thread suggestion"],
            generatedAt: 2000,
            providerId: "codex",
            model: "gpt-6-luna",
            error: null,
            clickBehavior: "send",
            enabled: true,
          };
        },
      },
    });

    // Switch to thr_new before thr_old resolves
    await slot.behavior.setComposerScope({
      kind: "thread",
      threadId: "thr_new",
      projectId: "proj_1",
      environmentId: "env_1",
    });
    await slot.findByText("New thread suggestion");

    // Now resolve the stale thr_old response — it must be ignored
    resolveOld({
      threadId: "thr_old",
      status: "ready",
      suggestions: ["Stale old suggestion"],
      generatedAt: 1000,
      providerId: "codex",
      model: "gpt-6-luna",
      error: null,
      clickBehavior: "send",
      enabled: true,
    });

    await waitFor(() => {
      expect(slot.queryByText("New thread suggestion")).not.toBeNull();
    });
    expect(slot.queryByText("Stale old suggestion")).toBeNull();
  });

  it("shows, edits and updates a project's memory", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const section = app.settingsSections.find((item) => item.id === "memory");
    const project = (id: string, text: string, updatedAt: number | null) => ({
      projectId: id,
      projectName: id,
      text,
      replies: 12,
      updatedAt,
      error: null,
      updating: false,
    });
    const projects = [
      project("proj_empty", "", null),
      project("proj_1", "- Commits last", 1000),
    ];
    const save = vi.fn((input: { projectId: string; text: string }) => {
      projects[1] = { ...projects[1]!, text: input.text };
      return { ok: true as const };
    });
    const update = vi.fn(() => ({ updated: true }));
    const slot = renderSlot(section!, {}, {
      rpc: {
        getMemory: () => ({ enabled: true, projects: [...projects] }),
        saveMemory: save,
        updateMemory: update,
      },
    });

    // Opens on the project whose memory changed last.
    const box = (await slot.findByLabelText("Memory")) as HTMLTextAreaElement;
    expect(box.value).toBe("- Commits last");
    expect(slot.queryByText(/learned from 12 replies/)).not.toBeNull();

    fireEvent.change(box, { target: { value: "- Reviews first" } });
    // A draft must be saved or discarded before an update can replace it.
    expect(slot.queryByText("Update memory")).toBeNull();
    fireEvent.click(slot.getByText("Save"));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        projectId: "proj_1",
        text: "- Reviews first",
      }),
    );
    fireEvent.click(await slot.findByText("Update memory"));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ projectId: "proj_1" }),
    );
  });

  it("ignores a memory response that arrives after a newer one", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const section = app.settingsSections.find((item) => item.id === "memory");
    const state = (updating: boolean) => ({
      enabled: true,
      projects: [
        {
          projectId: "proj_1",
          projectName: "Demo",
          text: "- Commits last",
          replies: 77,
          updatedAt: 1000,
          error: null,
          updating,
        },
      ],
    });
    let resolveOld!: (value: unknown) => void;
    const old = new Promise((resolve) => (resolveOld = resolve));
    let calls = 0;
    const slot = renderSlot(section!, {}, {
      rpc: {
        getMemory: () => {
          calls += 1;
          return (calls === 1 ? old : state(false)) as never;
        },
      },
    });
    await slot.behavior.emitRealtime("memory-changed", { projectId: "proj_1" });
    await slot.findByText(/learned from 77 replies/);
    resolveOld(state(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slot.queryByText("Updating…")).toBeNull();
  });

  it("clears memory only after a confirmation", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const section = app.settingsSections.find((item) => item.id === "memory");
    const clear = vi.fn(() => ({ ok: true as const }));
    const slot = renderSlot(section!, {}, {
      rpc: {
        getMemory: () => ({
          enabled: true,
          projects: [
            {
              projectId: "proj_clear",
              projectName: "Demo",
              text: "- Commits last",
              replies: 31,
              updatedAt: 1000,
              error: null,
              updating: false,
            },
          ],
        }),
        clearMemory: clear,
      },
    });
    const view = within(
      (await slot.findByText(/learned from 31 replies/)).closest<HTMLElement>(
        "[data-bb-plugin-root]",
      )!,
    );
    fireEvent.click(view.getByText("Clear"));
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(view.getByText("Keep"));
    expect(view.queryByText("Delete memory")).toBeNull();

    fireEvent.click(view.getByText("Clear"));
    fireEvent.click(view.getByText("Delete memory"));
    await waitFor(() =>
      expect(clear).toHaveBeenCalledWith({ projectId: "proj_clear" }),
    );
  });
});
