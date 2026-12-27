import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_THREAD_ACTION_GROUPS,
  experimental_showErrorToast,
  experimental_usePluginId,
  experimental_useThread,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import {
  moveThreadResultSchema,
  type MoveHistoryEntry,
  type MoveThreadResult,
  type OriginalThreadAction,
  type ProjectOption,
} from "./move-schemas.js";

type DialogListener = (threadId: string) => void;
const dialogListeners = new Set<DialogListener>();

export function requestMoveThreadDialog(threadId: string): void {
  for (const listener of dialogListeners) {
    listener(threadId);
  }
}

function dispositionLabel(action: OriginalThreadAction): string {
  return action === "delete" ? "delete original" : "archive original";
}

function showMoveResult(result: MoveThreadResult): void {
  const moved = `Moved to "${result.targetProjectName}"`;
  if (result.originalDispositionApplied === "failed") {
    toast.warning(
      `${moved}, but could not ${result.originalAction} the original`,
      { description: result.warnings.join(" ") },
    );
    return;
  }
  const message = `${moved} (${result.eventCount} events verified, original ${result.originalDispositionApplied})`;
  if (result.warnings.length > 0) {
    toast.warning(message, { description: result.warnings.join(" ") });
  } else {
    toast.success(message);
  }
}

function useMoveProjectsData() {
  const sdk = useSdk();
  const pluginId = experimental_usePluginId();
  const { values } = useSettings();
  const [projects, setProjects] = useState<ProjectOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    sdk.projects
      .list({ includePersonal: true })
      .then((list) => {
        if (cancelled) return;
        setProjects(
          list.map((project) => ({
            id: project.id,
            name: project.name,
            kind: project.kind,
          })),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sdk]);

  const rawDefault = values?.defaultOriginalAction;
  const defaultOriginalAction: OriginalThreadAction =
    rawDefault === "delete" ? "delete" : "archive";

  return { projects, pluginId, defaultOriginalAction };
}

function MoveThreadDialogOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();

  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [targetProjectId, setTargetProjectId] = useState<string>("");
  const [originalAction, setOriginalAction] =
    useState<OriginalThreadAction>("archive");
  const [busy, setBusy] = useState<"idle" | "dry-run" | "moving">("idle");
  const [lastResult, setLastResult] = useState<MoveThreadResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const threadState = experimental_useThread(openThreadId ?? "");
  const sourceThread =
    threadState.status === "ready" ? threadState.thread : null;

  useEffect(() => {
    const onOpen: DialogListener = (threadId) => {
      setOpenThreadId(threadId);
      setLastResult(null);
      setErrorMessage(null);
      setTargetProjectId("");
    };
    dialogListeners.add(onOpen);
    return () => {
      dialogListeners.delete(onOpen);
    };
  }, []);

  useEffect(() => {
    if (openThreadId === null) return;
    let cancelled = false;
    rpc
      .call("move_listProjects", null)
      .then((data) => {
        if (cancelled) return;
        setProjects(data.projects);
        setOriginalAction(data.defaultOriginalAction);
      })
      .catch((error) => {
        if (cancelled) return;
        setErrorMessage(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [openThreadId, rpc]);

  useEffect(() => {
    if (openThreadId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && busy === "idle") {
        event.preventDefault();
        setOpenThreadId(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [busy, openThreadId]);

  const availableTargets = projects.filter(
    (project) => project.id !== sourceThread?.projectId,
  );

  useEffect(() => {
    if (targetProjectId === "" && availableTargets.length > 0) {
      setTargetProjectId(availableTargets[0]!.id);
    }
  }, [availableTargets, targetProjectId]);

  const runMove = useCallback(
    async (dryRun: boolean) => {
      if (openThreadId === null || targetProjectId === "" || busy !== "idle") {
        return;
      }
      setBusy(dryRun ? "dry-run" : "moving");
      setErrorMessage(null);
      try {
        const result = await rpc.call("move_thread", {
          threadId: openThreadId,
          targetProjectId,
          originalAction,
          dryRun,
        });
        setLastResult(result);
        if (!dryRun) {
          showMoveResult(result);
          setOpenThreadId(null);
          navigate.toThread(result.targetThreadId);
        }
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy("idle");
      }
    },
    [busy, navigate, openThreadId, originalAction, rpc, targetProjectId],
  );

  if (openThreadId === null) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-thread-dialog-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && busy === "idle") {
          setOpenThreadId(null);
        }
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-foreground shadow-lg">
        <div className="space-y-1">
          <h2
            id="move-thread-dialog-title"
            className="text-base font-semibold leading-snug text-foreground"
          >
            Move conversation to another project
          </h2>
          <p className="text-xs text-muted-foreground">
            Exports, rewrites, and runs 3 verification gates before modifying
            the original thread.
          </p>
        </div>

        <div className="mt-4 space-y-4 text-sm">
          {sourceThread ? (
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              <div className="font-medium text-foreground">
                {sourceThread.title ??
                  sourceThread.titleFallback ??
                  sourceThread.id}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                Current project:{" "}
                {projects.find((p) => p.id === sourceThread.projectId)?.name ??
                  sourceThread.projectId}
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor="move-target-project"
              className="block text-xs font-medium text-foreground"
            >
              Destination project
            </label>
            <select
              id="move-target-project"
              value={targetProjectId}
              onChange={(event) => {
                setTargetProjectId(event.target.value);
                setLastResult(null);
              }}
              disabled={busy !== "idle" || availableTargets.length === 0}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {availableTargets.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="move-original-action"
              className="block text-xs font-medium text-foreground"
            >
              Original thread after verification passes
            </label>
            <select
              id="move-original-action"
              value={originalAction}
              onChange={(event) => {
                setOriginalAction(event.target.value as OriginalThreadAction);
                setLastResult(null);
              }}
              disabled={busy !== "idle"}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="archive">Archive original (Recommended)</option>
              <option value="delete">Delete original</option>
            </select>
          </div>

          {errorMessage !== null ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}

          {lastResult !== null && lastResult.dryRun ? (
            <div
              role="status"
              className="space-y-1.5 rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <div className="font-medium text-foreground">
                Dry-run verification passed ({lastResult.eventCount} events,{" "}
                {lastResult.attachmentCount} attachments)
              </div>
              {lastResult.verification.gates.map((gate) => (
                <div key={gate.gate} className="text-muted-foreground">
                  <span className="font-mono text-foreground">{gate.gate}</span>
                  : {gate.checks.length} checks passed
                </div>
              ))}
              {lastResult.warnings.map((warning, idx) => (
                <div key={idx} className="text-muted-foreground">
                  Note: {warning}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy !== "idle"}
            onClick={() => setOpenThreadId(null)}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-md px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy !== "idle" || targetProjectId === ""}
            onClick={() => void runMove(true)}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-md border border-input bg-transparent px-3 text-xs font-medium text-foreground hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
          >
            {busy === "dry-run" ? "Verifying…" : "Verify (dry run)"}
          </button>
          <button
            type="button"
            disabled={busy !== "idle" || targetProjectId === ""}
            onClick={() => void runMove(false)}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-md bg-foreground px-3 text-xs font-medium text-background hover:bg-foreground/90 disabled:pointer-events-none disabled:opacity-50"
          >
            {busy === "moving" ? "Moving…" : "Move thread"}
          </button>
        </div>
      </div>
    </div>
  );
}

function MoveHistorySettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [entries, setEntries] = useState<MoveHistoryEntry[] | null>(null);

  const load = useCallback(() => {
    rpc
      .call("move_history", { limit: 20 })
      .then((res) => setEntries(res.entries))
      .catch(() => setEntries([]));
  }, [rpc]);

  useEffect(() => {
    load();
  }, [load]);
  useRealtime("move-history-changed", load);

  if (entries === null) {
    return (
      <div className="text-sm text-muted-foreground">Loading move history…</div>
    );
  }
  if (entries.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
        No verified thread moves recorded yet.
      </div>
    );
  }

  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {entries.map((entry) => (
        <li
          key={entry.id}
          className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
        >
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-foreground">
              {entry.sourceProjectName} → {entry.targetProjectName}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground">
              {entry.sourceThreadId} → {entry.targetThreadId} •{" "}
              {entry.eventCount} events ({entry.originalAction})
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate.toThread(entry.targetThreadId)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-transparent px-3 text-xs font-medium text-foreground hover:bg-muted"
          >
            <Icon name="ArrowRight" className="size-3.5" />
            Open
          </button>
        </li>
      ))}
    </ul>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "move-thread-dialog",
    component: MoveThreadDialogOverlay,
  });

  app.slots.settingsSection({
    id: "move-history",
    title: "Recent verified moves",
    description:
      "Every conversation move recorded after passing pre-move, archive checksum, and post-import verification.",
    component: MoveHistorySettingsSection,
  });

  app.slots.experimental_threadAction({
    id: "move-to-project",
    title: "Move to project",
    icon: "Folder",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 90,
    useData: useMoveProjectsData,
    item: ({ thread, data, sdk, navigate }) => {
      const targets = data.projects.filter(
        (project) => project.id !== thread.projectId,
      );
      if (targets.length === 0) return null;

      return {
        label: "Move to project",
        icon: "Folder",
        choices: {
          heading: "Move to project",
          hint: `Verified move • ${dispositionLabel(data.defaultOriginalAction)}`,
          items: [
            ...targets.map((project) => ({
              id: project.id,
              label: project.name,
              icon: "Folder",
            })),
            {
              id: "__dialog__",
              label: "Move with options…",
              icon: "Settings",
            },
          ],
        },
        run: async ({ value }) => {
          if (!value) return;
          if (value === "__dialog__") {
            requestMoveThreadDialog(thread.id);
            return;
          }
          try {
            const result = await sdk.plugins.callRpc({
              pluginId: data.pluginId,
              method: "move_thread",
              input: {
                threadId: thread.id,
                targetProjectId: value,
              },
              outputSchema: moveThreadResultSchema,
            });
            showMoveResult(result);
            navigate.toThread(result.targetThreadId);
          } catch (error) {
            experimental_showErrorToast({
              error,
              fallbackMessage: "Could not move thread to target project",
            });
          }
        },
      };
    },
  });

  app.commands.register({
    id: "open-move-dialog",
    title: "Move thread to another project…",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ threadId }) => {
      if (threadId !== null) {
        requestMoveThreadDialog(threadId);
      }
    },
  });
});
