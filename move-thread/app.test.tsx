// @vitest-environment jsdom
import { act, fireEvent, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { requestMoveThreadDialog } from "./app.js";

describe("move-thread frontend app", () => {
  it("registers thread action, overlay dialog, settings section, and command", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    expect(
      app.threadActions.some((action) => action.id === "move-to-project"),
    ).toBe(true);
    expect(
      app.appOverlays.some((overlay) => overlay.id === "move-thread-dialog"),
    ).toBe(true);
    expect(
      app.settingsSections.some((section) => section.id === "move-history"),
    ).toBe(true);
    expect(
      app.commands.some((command) => command.id === "open-move-dialog"),
    ).toBe(true);
  });

  it("opens the move dialog, runs dry-run verification, and moves the thread", async () => {
    const app = await loadPluginApp(() => import("./app.js"));
    const overlay = app.appOverlays.find(
      (entry) => entry.id === "move-thread-dialog",
    );
    expect(overlay).toBeDefined();

    const slot = renderSlot(
      overlay!,
      {},
      {
        rpc: {
          move_listProjects: () => ({
            projects: [
              { id: "proj_personal", name: "Personal", kind: "personal" },
              { id: "proj_target", name: "bb-plugins", kind: "standard" },
            ],
            defaultOriginalAction: "archive",
          }),
          move_thread: (input: {
            threadId: string;
            targetProjectId: string;
            originalAction?: string;
            dryRun?: boolean;
          }) => ({
            dryRun: Boolean(input.dryRun),
            sourceThreadId: input.threadId,
            targetThreadId: "thr_moved98765",
            sourceProjectId: "proj_personal",
            sourceProjectName: "Personal",
            targetProjectId: input.targetProjectId,
            targetProjectName: "bb-plugins",
            targetEnvironmentId: null,
            warnings: [],
            originalAction: input.originalAction ?? "archive",
            originalDispositionApplied: input.dryRun ? "dry-run" : "archived",
            eventCount: 12,
            attachmentCount: 0,
            verification: {
              passed: true,
              gates: [
                {
                  gate: "pre-move",
                  passed: true,
                  checks: [
                    { name: "distinct-projects", passed: true, detail: "ok" },
                  ],
                },
                {
                  gate: "archive-integrity",
                  passed: true,
                  checks: [
                    {
                      name: "event-count-preserved",
                      passed: true,
                      detail: "ok",
                    },
                  ],
                },
              ],
            },
          }),
        },
      },
    );

    act(() => {
      requestMoveThreadDialog("thr_source1234");
    });

    const dryRunButton = await slot.findByRole("button", {
      name: /Verify \(dry run\)/i,
    });
    await waitFor(() => {
      expect((dryRunButton as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(dryRunButton);

    await slot.findByText(/Dry-run verification passed/i);

    const moveButton = await slot.findByRole("button", {
      name: /^Move thread$/i,
    });
    fireEvent.click(moveButton);

    await waitFor(() => {
      expect(
        slot.inspection.rpcCalls.some(
          (call) =>
            call.method === "move_thread" &&
            (call.input as { dryRun?: boolean }).dryRun === false,
        ),
      ).toBe(true);
    });

    slot.lifecycle.unmount();
  });

  it.each([
    ["archived", "1 side chat(s) remain", /original archived/],
    ["failed", "archive failed: busy", /could not archive the original/],
  ] as const)(
    "shows warnings from the quick menu when the original is %s",
    async (originalDispositionApplied, warning, title) => {
      const warn = vi.spyOn(toast, "warning");
      const success = vi.spyOn(toast, "success");
      const toThread = vi.fn();
      const app = await loadPluginApp(() => import("./app.js"));
      const action = app.threadActions.find((a) => a.id === "move-to-project")!;
      const item = action.item({
        thread: { id: "thr_source1234", projectId: "proj_personal" },
        data: {
          pluginId: "move-thread",
          defaultOriginalAction: "archive",
          projects: [{ id: "proj_target", name: "Target", kind: "standard" }],
        },
        navigate: { toThread },
        sdk: {
          plugins: {
            callRpc: async () => ({
              targetProjectName: "Target",
              targetThreadId: "thr_moved98765",
              eventCount: 2,
              originalAction: "archive",
              originalDispositionApplied,
              warnings: [warning],
            }),
          },
        },
      } as never)!;
      await item.run!({ value: "proj_target" } as never);

      expect(success).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(title), {
        description: warning,
      });
      expect(toThread).toHaveBeenCalledWith("thr_moved98765");
      warn.mockRestore();
      success.mockRestore();
    },
  );
});
