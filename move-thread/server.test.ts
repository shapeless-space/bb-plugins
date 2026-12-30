import path from "node:path";
import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import {
  SESSION_IDENTITY_EVENT_TYPE,
  parseThreadArchive,
  serializeThreadArchive,
  type ParsedThreadArchive,
} from "./thread-archive.js";
import type { MoveThreadResult } from "./move-schemas.js";

async function makeExportedArchiveBytes(args: {
  threadId: string;
  projectId: string;
  title: string;
}): Promise<Uint8Array> {
  const sample: ParsedThreadArchive = {
    header: {
      archivedAt: null,
      createdAt: 1_700_000_000_000,
      exportedAt: 1_700_000_100_000,
      projectId: args.projectId,
      projectName: "Personal",
      providerId: "claude-code",
      threadId: args.threadId,
      title: args.title,
    },
    seekTable: {
      formatVersion: 1,
      frames: [],
      headerBytes: 1,
      lastSequence: 2,
      rawBytes: 0,
      rows: 2,
      threadId: args.threadId,
    },
    tables: [
      {
        table: "threads",
        values: {
          id: args.threadId,
          project_id: args.projectId,
          environment_id: "env_src",
          provider_id: "claude-code",
          title: args.title,
          status: "idle",
          section_id: null,
          visibility: "visible",
        },
      },
    ],
    events: [
      {
        id: "evt_src_1",
        threadId: args.threadId,
        environmentId: "env_src",
        scopeKind: "thread",
        turnId: "turn_1",
        providerThreadId: "sess_abc",
        sequence: 1,
        type: SESSION_IDENTITY_EVENT_TYPE,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: "{}",
        dataAsObject: true,
        createdAt: 1_700_000_001_000,
      },
      {
        id: "evt_src_2",
        threadId: args.threadId,
        environmentId: "env_src",
        scopeKind: "turn",
        turnId: "turn_1",
        providerThreadId: "sess_abc",
        sequence: 2,
        type: "turn/completed",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: '{"status":"completed"}',
        dataAsObject: true,
        createdAt: 1_700_000_002_000,
      },
    ],
    retained: [],
    attachments: [],
    attachmentParts: [],
  };
  return serializeThreadArchive(sample);
}

describe("move-thread server plugin", () => {
  it("uses only public SDK imports", async () => {
    const scan = await experimental_scanPublicSdkOnly(
      path.resolve(__dirname, "."),
      {
        allow: [
          /^react($|\/)/,
          /^react-dom($|\/)/,
          /^sonner$/,
          /^vitest($|\/)/,
          /^@testing-library\//,
        ],
      },
    );
    expect(scan.violations).toEqual([]);
    expect(scan.privateDependencies).toEqual([]);
  });

  const releaseCases = it.each(["archive", "delete", "in-progress", "busy", "offline", "active", "changed", "used-copy"] as const);
  releaseCases("requires confirmed writer release before disposition (%s)", async (release) => {
    const sourceThread = makeThreadResponse({
      id: "thr_source1234",
      projectId: "proj_personal",
      environmentId: "env_src",
      providerId: "claude-code",
      status: "idle",
      visibility: "visible",
      queuedMessageCount: 0,
      title: "Build move plugin",
    });
    const exportedBytes = await makeExportedArchiveBytes({
      threadId: sourceThread.id,
      projectId: sourceThread.projectId,
      title: sourceThread.title!,
    });

    const actions: string[] = [];
    const threadsStore = new Map([[sourceThread.id, sourceThread]]);
    const importedArchives = new Map<string, ParsedThreadArchive>();

    const { bb, harness } = createFakePluginHost({
      pluginId: "move-thread",
      sdk: {
        projects: {
          list: async () => [
            {
              id: "proj_personal",
              name: "Personal",
              kind: "personal",
              sources: [],
            },
            {
              id: "proj_target",
              name: "bb-plugins",
              kind: "standard",
              sources: [
                {
                  id: "src_1",
                  projectId: "proj_target",
                  type: "local_path",
                  hostId: "host_1",
                  path: "/work/bb-plugins",
                  isDefault: true,
                },
              ],
            },
          ],
        },
        environments: {
          get: async () => ({
            id: "env_src",
            hostId: "host_1",
            path: "/work/bb-plugins",
            status: "ready",
            isWorktree: false,
          }),
          list: async () => [
            {
              id: "env_target",
              hostId: "host_1",
              path: "/work/bb-plugins",
              status: "ready",
              isWorktree: false,
            },
          ],
        },
        threads: {
          get: async ({ threadId }) => {
            const found = threadsStore.get(threadId);
            if (!found) throw new Error(`missing ${threadId}`);
            if (release === "busy" && importedArchives.size && threadId === sourceThread.id) {
              return { ...found, queuedMessageCount: 1 };
            }
            if (release === "used-copy" && actions.length && threadId !== sourceThread.id) {
              return { ...found, queuedMessageCount: 1 };
            }
            return found;
          },
          list: async () => [],
          childSummary: async () => ({
            nonDeletedChildCount: 0,
            unarchivedDescendantCount: 0,
          }),
          experimental_backgroundTasks: {
            list: async () => ({ backgroundTasks: [] }),
          },
          storageFiles: async () => ({
            files: [],
            storageRootPath: "/tmp",
            truncated: false,
          }),
          experimental_export: async () => exportedBytes,
          experimental_import: async ({ file }) => {
            const bytes =
              file instanceof Uint8Array
                ? file
                : new Uint8Array(await (file as Blob).arrayBuffer());
            const parsed = await parseThreadArchive(bytes);
            importedArchives.set(parsed.header.threadId, parsed);
            const threadRow = parsed.tables.find((t) => t.table === "threads");
            threadsStore.set(
              parsed.header.threadId,
              makeThreadResponse({
                id: parsed.header.threadId,
                projectId: parsed.header.projectId,
                environmentId:
                  (threadRow?.values.environment_id as string | null) ?? null,
                providerId: parsed.header.providerId,
                status: "idle",
                title: parsed.header.title,
              }),
            );
            return {
              threadId: parsed.header.threadId,
              rows: parsed.events.length,
            };
          },
          events: {
            list: async ({ threadId }) => {
              if (threadId === sourceThread.id) {
                return [{ id: "evt_src_2", seq: release === "changed" && actions.length ? 3 : 2 }];
              }
              const parsed = importedArchives.get(threadId);
              const last = parsed?.events.at(-1);
              return last ? [{ id: last.id, seq: last.sequence }] : [];
            },
          },
          archive: async ({ threadId }) => {
            actions.push("archive");
            return { ok: true as const, archivedThreadIds: [threadId] };
          },
          delete: async ({ threadId }) => {
            actions.push(threadId === sourceThread.id ? "delete" : "rollback");
            return { ok: true as const };
          },
          stop: async () => {
            actions.push("stop");
            if (release === "offline" || release === "used-copy") throw new Error("machine offline");
            return {
              ok: true as const,
              status: release === "active" ? "active" as const : "idle" as const,
              progress: release === "in-progress" ? "in-progress" as const : "complete" as const,
            };
          },
        },
      },
    });

    await plugin(bb);

    try {
      // Dry run validates Gate 1 & Gate 2 without importing or archiving.
      const dryRun = (await harness.behavior.callRpc("move_thread", {
        threadId: sourceThread.id,
        targetProjectId: "proj_target",
        dryRun: true,
      })) as MoveThreadResult;
      expect(dryRun.dryRun).toBe(true);
      expect(dryRun.verification.passed).toBe(true);
      expect(dryRun.verification.gates.map((g) => g.gate)).toEqual([
        "pre-move",
        "archive-integrity",
      ]);
      expect(
        harness.inspection.sdk.callsTo("threads.experimental_import"),
      ).toHaveLength(0);
      expect(harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(0);

      expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);

      const move = harness.behavior.callRpc("move_thread", {
        threadId: sourceThread.id,
        targetProjectId: "proj_target",
        originalAction: release === "delete" ? "delete" : "archive",
      });
      if (release !== "archive" && release !== "delete") {
        if (release === "used-copy") {
          await expect(move).rejects.toThrow(/kept copy/);
          expect(actions).toEqual(["stop"]);
        } else {
          await expect(move).rejects.toThrow(/session release/);
          expect(actions).toEqual(
            release === "busy" ? ["rollback"] : ["stop", "rollback"],
          );
        }
        expect(await harness.behavior.callRpc("move_history", null)).toEqual({ entries: [] });
        return;
      }
      const moved = (await move) as MoveThreadResult;
      expect(actions).toEqual(["stop", release]);
      expect(moved.dryRun).toBe(false);
      expect(moved.verification.passed).toBe(true);
      expect(moved.verification.gates.map((g) => g.gate)).toEqual([
        "pre-move",
        "archive-integrity",
        "post-import",
      ]);
      expect(moved.targetEnvironmentId).toBe("env_target");
      expect(moved.originalDispositionApplied).toBe(release === "delete" ? "deleted" : "archived");
      expect(harness.inspection.sdk.callsTo("threads.stop")).toEqual([
        [{ threadId: sourceThread.id }],
      ]);
      expect(moved.warnings).toEqual([]);

      const history = (await harness.behavior.callRpc("move_history", null)) as {
        entries: Array<{ sourceThreadId: string; targetThreadId: string }>;
      };
      expect(history.entries).toHaveLength(1);
      expect(history.entries[0]?.targetThreadId).toBe(moved.targetThreadId);

      // A verified copy is no longer a cleanup candidate, however old it gets.
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
      await harness.behavior.runSchedule("abandoned-copies");
      clock.mockRestore();
      expect(actions).toEqual(["stop", release]);

      // CLI history lists the verified move.
      const cliHistory = await harness.behavior.runCli(["history"]);
      expect(cliHistory.exitCode).toBe(0);
      expect(cliHistory.stdout).toContain(moved.targetThreadId);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("refuses to touch the original thread if post-import Gate 3 verification fails", async () => {
    const sourceThread = makeThreadResponse({
      id: "thr_safe123456",
      projectId: "proj_personal",
      environmentId: null,
      providerId: "claude-code",
      status: "idle",
      visibility: "visible",
      queuedMessageCount: 0,
      title: "Sensitive conversation",
    });
    const exportedBytes = await makeExportedArchiveBytes({
      threadId: sourceThread.id,
      projectId: sourceThread.projectId,
      title: sourceThread.title!,
    });

    let importedId = "";
    let firstEventId = "";
    const { bb, harness } = createFakePluginHost({
      pluginId: "move-thread",
      sdk: {
        projects: {
          list: async () => [
            {
              id: "proj_personal",
              name: "Personal",
              kind: "personal",
              sources: [],
            },
            {
              id: "proj_target",
              name: "bb-plugins",
              kind: "standard",
              sources: [],
            },
          ],
        },
        threads: {
          get: async ({ threadId }) =>
            threadId === sourceThread.id
              ? sourceThread
              : makeThreadResponse({
                  id: importedId,
                  projectId: "proj_target",
                  environmentId: null,
                  providerId: "claude-code",
                  title: sourceThread.title,
                }),
          list: async () => [],
          childSummary: async () => ({
            nonDeletedChildCount: 0,
            unarchivedDescendantCount: 0,
          }),
          experimental_backgroundTasks: {
            list: async () => ({ backgroundTasks: [] }),
          },
          storageFiles: async () => ({
            files: [],
            storageRootPath: "/tmp",
            truncated: false,
          }),
          experimental_export: async () => exportedBytes,
          experimental_import: async ({ file }) => {
            const parsed = await parseThreadArchive(file as Uint8Array);
            importedId = parsed.header.threadId;
            firstEventId = parsed.events[0]!.id;
            // Simulate a short import (1 row instead of 2) — Gate 3 MUST catch this!
            return { threadId: importedId, rows: 1 };
          },
          events: {
            list: async ({ threadId }) =>
              threadId === sourceThread.id
                ? [{ id: "evt_src_2", seq: 2 }]
                : [{ id: firstEventId, seq: 1 }],
          },
          archive: async () => ({ ok: true as const, archivedThreadIds: [] }),
          delete: async () => ({ ok: true as const }),
        },
      },
    });

    await plugin(bb);

    try {
      await expect(
        harness.behavior.callRpc("move_thread", {
          threadId: sourceThread.id,
          targetProjectId: "proj_target",
          originalAction: "delete",
        }),
      ).rejects.toThrow(/post-import/i);

      expect(harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(0);
      expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);
      // The copy owns the agent session, so it must go; the original must not.
      const deletes = harness.inspection.sdk.callsTo("threads.delete");
      expect(deletes.map(([call]) => (call as { threadId: string }).threadId)).toEqual([
        importedId,
      ]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  async function dryRunHost(options: { childLookupFails?: boolean }) {
    const source = makeThreadResponse({
      id: "thr_folder1234",
      projectId: "proj_personal",
      environmentId: "env_src",
      providerId: "claude-code",
      status: "idle",
      visibility: "visible",
      queuedMessageCount: 0,
      title: "Folder",
    });
    const file = await makeExportedArchiveBytes({
      threadId: source.id,
      projectId: source.projectId,
      title: "Folder",
    });
    const environments = [
      { id: "env_elsewhere", hostId: "host_1", path: "/other", status: "ready" },
    ];
    const { bb, harness } = createFakePluginHost({
      pluginId: "move-thread",
      sdk: {
        projects: {
          list: async () => [
            { id: "proj_personal", name: "Personal", kind: "personal" },
            { id: "proj_target", name: "Target", kind: "standard" },
          ],
        },
        environments: {
          get: async () => ({ id: "env_src", hostId: "host_1", path: "/work" }),
          list: async ({ path: wanted }: { path?: string }) =>
            environments.filter((env) => env.path === wanted),
        },
        threads: {
          get: async () => source,
          list: async () => [],
          childSummary: async () => {
            if (options.childLookupFails) throw new Error("lookup failed");
            return { nonDeletedChildCount: 0, unarchivedDescendantCount: 0 };
          },
          experimental_backgroundTasks: {
            list: async () => ({ backgroundTasks: [] }),
          },
          experimental_export: async () => file,
        },
      } as never,
    });
    await plugin(bb);
    const result = harness.behavior.callRpc("move_thread", {
      threadId: source.id,
      targetProjectId: "proj_target",
      dryRun: true,
    }) as Promise<MoveThreadResult>;
    return result.finally(() => harness.lifecycle.dispose());
  }

  it("keeps the thread's folder when the target project only has others", async () => {
    expect((await dryRunHost({})).targetEnvironmentId).toBe("env_src");
  });

  it("stops when a safety lookup fails instead of assuming nothing is at risk", async () => {
    await expect(dryRunHost({ childLookupFails: true })).rejects.toThrow(
      "lookup failed",
    );
  });

  describe("copies left by a failed or interrupted import", () => {
    const COPY_AGE_MS = 11 * 60 * 1000;

    async function setup(options: {
      importSavesCopy: boolean;
      copyUsedImmediately?: boolean;
      firstDeleteFails?: boolean;
      sourceArchivedLater?: boolean;
      copyUsedLater?: boolean;
    }) {
      const source = makeThreadResponse({
        id: "thr_source1234",
        projectId: "proj_personal",
        environmentId: null,
        providerId: "claude-code",
        status: "idle",
        visibility: "visible",
        queuedMessageCount: 0,
        title: "Import",
      });
      const file = await makeExportedArchiveBytes({
        threadId: source.id,
        projectId: source.projectId,
        title: "Import",
      });
      const threads = new Map([[source.id, source]]);
      const newest = new Map([[source.id, 2]]);
      const deleted: string[] = [];
      let copyId = "";
      let importedEventId = "";
      let deleteFails = options.firstDeleteFails === true;
      const { bb, harness } = createFakePluginHost({
        pluginId: "move-thread",
        sdk: {
          projects: {
            list: async () => [
              { id: "proj_personal", name: "Personal", kind: "personal" },
              { id: "proj_target", name: "Target", kind: "standard" },
            ],
          },
          threads: {
            get: async ({ threadId }: { threadId: string }) => {
              const found = threads.get(threadId);
              if (found) return found;
              throw new experimental_BbHttpError({
                status: 404,
                code: "thread_not_found",
                message: "Thread not found",
                body: null,
              } as never);
            },
            list: async () => [],
            childSummary: async () => ({
              nonDeletedChildCount: 0,
              unarchivedDescendantCount: 0,
            }),
            experimental_backgroundTasks: {
              list: async () => ({ backgroundTasks: [] }),
            },
            experimental_export: async () => file,
            experimental_import: async ({ file: bytes }: { file: Uint8Array }) => {
              const archive = await parseThreadArchive(bytes);
              copyId = archive.header.threadId;
              importedEventId = archive.events.at(-1)!.id;
              if (options.importSavesCopy) {
                threads.set(copyId, makeThreadResponse({ id: copyId, status: "idle" }));
                newest.set(copyId, 2);
              }
              throw new Error("connection lost");
            },
            events: {
              list: async ({ threadId }: { threadId: string }) => [
                { id: options.copyUsedImmediately ? "new-event" : importedEventId, seq: newest.get(threadId) },
              ],
            },
            delete: async ({ threadId }: { threadId: string }) => {
              if (deleteFails) {
                deleteFails = false;
                throw new Error("busy");
              }
              deleted.push(threadId);
              threads.delete(threadId);
              return { ok: true };
            },
          },
        } as never,
      });
      await plugin(bb);
      const move = harness.behavior.callRpc("move_thread", {
        threadId: source.id,
        targetProjectId: "proj_target",
      });
      await expect(move).rejects.toThrow(/connection lost/);

      if (options.sourceArchivedLater) {
        threads.set(source.id, { ...source, archivedAt: Date.now() });
      }
      if (options.copyUsedLater) newest.set(copyId, 3);
      const runCleanupLater = async () => {
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + COPY_AGE_MS);
        try {
          await harness.behavior.runSchedule("abandoned-copies");
        } finally {
          clock.mockRestore();
        }
      };
      return { harness, copyId, deleted, runCleanupLater };
    }

    it("keeps a used copy even if the import reports failure and the sequence matches", async () => {
      const { harness, deleted, runCleanupLater } = await setup({
        importSavesCopy: true,
        copyUsedImmediately: true,
      });
      await runCleanupLater();
      expect(deleted).toEqual([]);
      await harness.lifecycle.dispose();
    });

    it("removes the copy when the import saved it but reported an error", async () => {
      const { harness, copyId, deleted } = await setup({ importSavesCopy: true });
      expect(deleted).toEqual([copyId]);
      await harness.lifecycle.dispose();
    });

    it("deletes nothing when the import saved no copy", async () => {
      const { harness, deleted, runCleanupLater } = await setup({
        importSavesCopy: false,
      });
      await runCleanupLater();
      expect(deleted).toEqual([]);
      await harness.lifecycle.dispose();
    });

    it("removes an abandoned copy later, but not while the move could still run", async () => {
      const { harness, copyId, deleted, runCleanupLater } = await setup({
        importSavesCopy: true,
        firstDeleteFails: true,
      });
      await harness.behavior.runSchedule("abandoned-copies");
      expect(deleted).toEqual([]);
      await runCleanupLater();
      expect(deleted).toEqual([copyId]);
      await harness.lifecycle.dispose();
    });

    it.each(["sourceArchivedLater", "copyUsedLater"] as const)(
      "keeps the copy when it may be the only complete one (%s)",
      async (change) => {
        const { harness, deleted, runCleanupLater } = await setup({
          importSavesCopy: true,
          firstDeleteFails: true,
          [change]: true,
        });
        await runCleanupLater();
        expect(deleted).toEqual([]);
        await harness.lifecycle.dispose();
      },
    );
  });
});
