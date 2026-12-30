import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  experimental_showErrorToast,
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { MemoryState, rpcContract } from "./server";
import {
  MEMORY_FIRST_REPLIES,
  MEMORY_MAX_CHARS,
  MEMORY_UPDATE_REPLIES,
} from "./memory-logic.js";
import { Button } from "@/components/ui/button";

const MEMORY_CHANGED_CHANNEL = "memory-changed";

type ProjectMemory = MemoryState["projects"][number];

function describe(project: ProjectMemory): string {
  if (project.updating) return "Updating…";
  if (!project.text || project.updatedAt === null) return "No memory yet";
  const updated = `Updated ${new Date(project.updatedAt).toLocaleString()}`;
  return project.replies > 0
    ? `${updated} · learned from ${project.replies} replies`
    : updated;
}

export function MemorySettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const pluginId = experimental_usePluginId();
  const [state, setState] = useState<MemoryState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Kept per project, so a refresh or a project switch never loses typing.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const next = await rpc.call("getMemory", null);
      // An update sends several signals; only the newest answer is current.
      if (seq === requestSeqRef.current) setState(next);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not load memory",
      });
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(MEMORY_CHANGED_CHANNEL, () => {
    void load();
  });

  const projects = state?.projects ?? [];
  const project =
    projects.find((item) => item.projectId === selectedId) ??
    [...projects].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  if (!state || !project) return null;

  const { projectId } = project;
  const draft = drafts[projectId] ?? project.text;
  const dirty = draft !== project.text;

  const discardDraft = () =>
    setDrafts(({ [projectId]: _discarded, ...rest }) => rest);

  const run = async (action: () => Promise<string>, fallback: string) => {
    // Stay on this project even if the update changes the default choice.
    setSelectedId(projectId);
    setBusy(true);
    try {
      toast.success(await action());
    } catch (error) {
      experimental_showErrorToast({ error, fallbackMessage: fallback });
    } finally {
      await load();
      setBusy(false);
    }
  };

  const disabled = busy || project.updating;

  return (
    <div
      data-bb-plugin={pluginId}
      data-bb-plugin-root
      className="space-y-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select
          aria-label="Project"
          value={projectId}
          onChange={(event) => {
            setSelectedId(event.target.value);
            setConfirmingId(null);
          }}
          className="max-w-full rounded-md border border-border bg-card px-2 py-1.5 text-sm text-foreground"
        >
          {projects.map((item) => (
            <option key={item.projectId} value={item.projectId}>
              {item.projectName}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground" role="status">
          {describe(project)}
        </span>
      </div>

      <textarea
        aria-label="Memory"
        rows={8}
        maxLength={MEMORY_MAX_CHARS}
        value={draft}
        disabled={disabled}
        placeholder={`Built after ${MEMORY_FIRST_REPLIES} replies in this project. You can also write your own.`}
        onChange={(event) =>
          setDrafts((prev) => ({ ...prev, [projectId]: event.target.value }))
        }
        className="w-full resize-y rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-60"
      />

      {project.error ? (
        <p className="text-xs text-destructive">
          Last update failed: {project.error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {dirty ? (
          <>
            <Button
              type="button"
              size="sm"
              disabled={disabled || draft.trim().length === 0}
              onClick={() =>
                void run(async () => {
                  await rpc.call("saveMemory", { projectId, text: draft });
                  discardDraft();
                  return "Memory saved";
                }, "Could not save memory")
              }
            >
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={discardDraft}
            >
              Discard changes
            </Button>
          </>
        ) : confirmingId === projectId ? (
          <>
            <span className="text-xs text-muted-foreground">
              Delete this memory, including your own edits?
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setConfirmingId(null);
                void run(async () => {
                  await rpc.call("clearMemory", { projectId });
                  return "Memory cleared";
                }, "Could not clear memory");
              }}
            >
              Delete memory
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingId(null)}
            >
              Keep
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !state.enabled}
              onClick={() =>
                void run(async () => {
                  const { updated } = await rpc.call("updateMemory", {
                    projectId,
                  });
                  return updated
                    ? "Memory updated"
                    : "Memory is already up to date";
                }, "Could not update memory")
              }
            >
              Update memory
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || !project.text}
              onClick={() => setConfirmingId(projectId)}
            >
              Clear
            </Button>
          </>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {state.enabled
          ? `Updates itself after every ${MEMORY_UPDATE_REPLIES} new replies in a project. Each update sends your recent replies, and the end of the agent messages before them, to the suggestion model.`
          : "Learn from past replies is off, so memory is neither used nor updated."}
      </p>
    </div>
  );
}
