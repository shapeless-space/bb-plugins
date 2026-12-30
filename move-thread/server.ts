import { randomUUID } from "node:crypto";
import {
  defineRpcContract,
  experimental_BbHttpError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  moveHistoryEntrySchema,
  moveThreadResultSchema,
  originalActionSchema,
  projectOptionSchema,
  type MoveHistoryEntry,
  type MoveThreadResult,
  type OriginalThreadAction,
} from "./move-schemas.js";
import {
  ThreadArchiveError,
  generateBbThreadId,
  parseThreadArchive,
  rewriteThreadArchive,
  serializeThreadArchive,
  type ThreadMovePlan,
} from "./thread-archive.js";
import {
  verifyImportedThread,
  verifyPreMove,
  verifyRewrittenArchive,
} from "./verification.js";

export const MOVE_HISTORY_CHANGED = "move-history-changed";

/**
 * Leaves time for a move that is still running, including one that a plugin
 * reload is waiting for, before its copy counts as abandoned.
 */
const ABANDONED_IMPORT_AGE_MS = 10 * 60 * 1000;

export const rpcContract = defineRpcContract({
  move_listProjects: {
    input: z.null(),
    output: z
      .object({
        projects: z.array(projectOptionSchema),
        defaultOriginalAction: originalActionSchema,
      })
      .strict(),
  },
  move_thread: {
    input: z
      .object({
        threadId: z.string().trim().min(1),
        targetProjectId: z.string().trim().min(1),
        originalAction: originalActionSchema.optional(),
        dryRun: z.boolean().optional(),
      })
      .strict(),
    output: moveThreadResultSchema,
  },
  move_history: {
    input: z
      .object({
        limit: z.number().int().min(1).max(100).optional(),
      })
      .strict()
      .nullable(),
    output: z
      .object({
        entries: z.array(moveHistoryEntrySchema),
      })
      .strict(),
  },
});

function extractHttpMessage(error: experimental_BbHttpError): string | null {
  if (
    typeof error.body === "object" &&
    error.body !== null &&
    "message" in error.body &&
    typeof (error.body as { message?: unknown }).message === "string"
  ) {
    const msg = (error.body as { message: string }).message.trim();
    if (msg.length > 0) return msg;
  }
  return error.message.trim() || null;
}

function toRpcRefusal(error: unknown, fallbackMessage: string): never {
  if (error instanceof experimental_PluginRpcRefusal) {
    throw error;
  }
  if (error instanceof ThreadArchiveError) {
    throw new experimental_PluginRpcRefusal({
      code: "invalid",
      message: error.message,
    });
  }
  if (error instanceof experimental_BbHttpError) {
    const message = extractHttpMessage(error) ?? fallbackMessage;
    if (error.status === 404) {
      throw new experimental_PluginRpcRefusal({ code: "not_found", message });
    }
    if (error.status === 409) {
      throw new experimental_PluginRpcRefusal({ code: "conflict", message });
    }
    if (error.status === 400 || error.status === 422) {
      throw new experimental_PluginRpcRefusal({ code: "invalid", message });
    }
    if (error.status === 403) {
      throw new experimental_PluginRpcRefusal({ code: "forbidden", message });
    }
  }
  throw error;
}

function formatFailedGate(
  gateName: string,
  checks: ReadonlyArray<{ name: string; passed: boolean; detail: string }>,
): string {
  const failures = checks
    .filter((check) => !check.passed)
    .map((check) => check.detail);
  return `Verification failed (${gateName}): ${failures.join("; ")}`;
}

interface MoveArgs {
  threadId: string;
  targetProjectQuery: string;
  originalAction?: OriginalThreadAction;
  dryRun?: boolean;
}

const pendingImportSchema = z.object({
  copyId: z.string(),
  sourceId: z.string(),
  lastSequence: z.number().int().nullable(),
});

const historyRowSchema = z.object({
  id: z.string(),
  sourceThreadId: z.string(),
  targetThreadId: z.string(),
  sourceProjectId: z.string(),
  sourceProjectName: z.string(),
  targetProjectId: z.string(),
  targetProjectName: z.string(),
  originalAction: originalActionSchema,
  eventCount: z.number().int().nonnegative(),
  createdAt: z.number().int(),
});

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    defaultOriginalAction: {
      type: "select",
      label: "After verified move, handle original thread by",
      options: ["archive", "delete"],
      experimental_optionLabels: {
        archive: "Archive original (Recommended)",
        delete: "Delete original",
      },
      default: "archive",
    },
  });

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS move_history (
       id TEXT PRIMARY KEY,
       source_thread_id TEXT NOT NULL,
       target_thread_id TEXT NOT NULL,
       source_project_id TEXT NOT NULL,
       source_project_name TEXT NOT NULL,
       target_project_id TEXT NOT NULL,
       target_project_name TEXT NOT NULL,
       original_action TEXT NOT NULL,
       event_count INTEGER NOT NULL,
       verification_json TEXT NOT NULL,
       created_at INTEGER NOT NULL
     );
     CREATE INDEX IF NOT EXISTS move_history_created_idx
       ON move_history(created_at DESC);`,
    // Imports whose copy has not been verified yet; see removeAbandonedCopies.
    `CREATE TABLE pending_imports (
       copy_thread_id TEXT PRIMARY KEY,
       source_thread_id TEXT NOT NULL,
       last_sequence INTEGER,
       created_at INTEGER NOT NULL
     );`,
  ]);

  function forgetPendingImport(copyId: string): void {
    db.prepare("DELETE FROM pending_imports WHERE copy_thread_id = ?").run(
      copyId,
    );
  }

  function listHistory(limit = 30): MoveHistoryEntry[] {
    const rows = db
      .prepare(
        `SELECT
           id,
           source_thread_id AS sourceThreadId,
           target_thread_id AS targetThreadId,
           source_project_id AS sourceProjectId,
           source_project_name AS sourceProjectName,
           target_project_id AS targetProjectId,
           target_project_name AS targetProjectName,
           original_action AS originalAction,
           event_count AS eventCount,
           created_at AS createdAt
         FROM move_history
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit);
    return z.array(historyRowSchema).parse(rows);
  }

  function recordHistory(result: MoveThreadResult, createdAt: number): void {
    db.prepare(
      `INSERT INTO move_history (
         id, source_thread_id, target_thread_id,
         source_project_id, source_project_name,
         target_project_id, target_project_name,
         original_action, event_count, verification_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `mv_${randomUUID().slice(0, 12)}`,
      result.sourceThreadId,
      result.targetThreadId,
      result.sourceProjectId,
      result.sourceProjectName,
      result.targetProjectId,
      result.targetProjectName,
      result.originalAction,
      result.eventCount,
      JSON.stringify(result.verification),
      createdAt,
    );
    bb.realtime.publish(MOVE_HISTORY_CHANGED, {
      sourceThreadId: result.sourceThreadId,
      targetThreadId: result.targetThreadId,
    });
  }

  async function listAllProjects() {
    return bb.sdk.projects.list({ includePersonal: true });
  }

  /**
   * Agent sessions are tied to their folder, so never point the thread at a
   * different one. Use the target project's environment for the same folder
   * when it has one; otherwise keep the current environment.
   */
  async function resolveTargetEnvironmentId(args: {
    sourceEnvironmentId: string | null;
    targetProjectId: string;
  }): Promise<string | null> {
    if (args.sourceEnvironmentId === null) return null;
    const source = await bb.sdk.environments.get({
      environmentId: args.sourceEnvironmentId,
    });
    if (source.path === null) return source.id;
    const matches = await bb.sdk.environments.list({
      projectId: args.targetProjectId,
      hostId: source.hostId,
      path: source.path,
      status: "ready",
      limit: 1,
    });
    return matches[0]?.id ?? source.id;
  }

  const moving = new Set<string>();

  async function executeVerifiedMove(
    args: MoveArgs,
  ): Promise<MoveThreadResult> {
    if (moving.has(args.threadId)) {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: `Thread ${args.threadId} is already being moved.`,
      });
    }
    moving.add(args.threadId);
    try {
      return await runVerifiedMove(args);
    } finally {
      moving.delete(args.threadId);
    }
  }

  /**
   * Delete an imported copy that failed verification. While it exists it owns
   * the agent session, so the original could not continue.
   */
  async function removeCopy(copyId: string, reason: string): Promise<void> {
    try {
      await bb.sdk.threads.delete({
        threadId: copyId,
        childThreadsConfirmed: false,
      });
      forgetPendingImport(copyId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      bb.log.error(`could not remove copy ${copyId}: ${detail}`);
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: `${reason}. The copy ${copyId} could not be removed (${detail}); delete it so the original can continue. Cleanup will also be retried automatically.`,
      });
    }
  }

  /** The live thread, or null when it does not exist. Other errors throw. */
  async function findThread(threadId: string) {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.deletedAt === null ? thread : null;
    } catch (error) {
      if (error instanceof experimental_BbHttpError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async function newestSequence(threadId: string): Promise<number | null> {
    const [newest] = await bb.sdk.threads.events.list({
      threadId,
      order: "desc",
      limit: 1,
    });
    return newest?.seq ?? null;
  }

  async function discardUnusedCopy(
    copyId: string,
    sourceId: string,
    lastSequence: number | null,
    reason: string,
    importedEvents?: ReadonlyArray<{ id: string; sequence: number }>,
  ): Promise<"kept" | "removed" | "missing"> {
    const [copy, source] = await Promise.all([
      findThread(copyId),
      findThread(sourceId),
    ]);
    if (copy === null) {
      // An import that timed out can appear later. Leave it for the sweep.
      if (!importedEvents) forgetPendingImport(copyId);
      return "missing";
    }
    const [latest] = await bb.sdk.threads.events.list({
      threadId: copyId,
      order: "desc",
      limit: 1,
    });
    // A partial import can end before the expected sequence. Only discard
    // such a copy if its last event belongs to this exact archive.
    const unchanged = importedEvents
      ? !latest || importedEvents.some(
          (event) => event.sequence === latest.seq && event.id === latest.id,
        )
      : (latest?.seq ?? null) === lastSequence;
    const unused =
      (copy.status === "idle" || copy.status === "error") &&
      (copy.queuedMessageCount ?? 0) === 0 &&
      unchanged;
    if (source === null || source.archivedAt !== null || !unused) {
      bb.log.warn(
        `Kept ${copyId}, an unverified copy of ${sourceId} from an interrupted move`,
      );
      forgetPendingImport(copyId);
      return "kept";
    }
    await removeCopy(copyId, reason);
    return "removed";
  }

  /**
   * Remove copies left by a move that stopped before verification, for example
   * because bb quit. A copy is kept when the original is gone or archived, or
   * when the copy has been used: it may then be the only complete one.
   */
  async function removeAbandonedCopies(): Promise<void> {
    const pending = z.array(pendingImportSchema).parse(
      db
        .prepare(
          `SELECT copy_thread_id AS copyId, source_thread_id AS sourceId,
                  last_sequence AS lastSequence
           FROM pending_imports WHERE created_at <= ?`,
        )
        .all(Date.now() - ABANDONED_IMPORT_AGE_MS),
    );
    for (const { copyId, sourceId, lastSequence } of pending) {
      if (moving.has(sourceId)) continue;
      try {
        await discardUnusedCopy(
          copyId,
          sourceId,
          lastSequence,
          `The move of ${sourceId} was interrupted`,
        );
      } catch (error) {
        bb.log.warn(
          `Will retry cleaning up copy ${copyId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  bb.background.schedule(
    "abandoned-copies",
    "*/10 * * * *",
    removeAbandonedCopies,
  );

  async function runVerifiedMove(args: MoveArgs): Promise<MoveThreadResult> {
    const currentSettings = await settings.get();
    const originalAction: OriginalThreadAction =
      args.originalAction ??
      (originalActionSchema.safeParse(currentSettings.defaultOriginalAction)
        .success
        ? (currentSettings.defaultOriginalAction as OriginalThreadAction)
        : "archive");
    const dryRun = args.dryRun === true;

    let sourceThread;
    try {
      sourceThread = await bb.sdk.threads.get({ threadId: args.threadId });
    } catch (error) {
      toRpcRefusal(error, `Thread "${args.threadId}" was not found.`);
    }

    const projects = await listAllProjects();
    const query = args.targetProjectQuery.trim();
    const named = projects.filter(
      (p) => p.name.toLowerCase() === query.toLowerCase(),
    );
    const targetProject = projects.find((p) => p.id === query) ?? named[0];
    if (targetProject?.id !== query && named.length > 1) {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: `Several projects are named "${query}"; use an ID: ${named.map((p) => p.id).join(", ")}`,
      });
    }
    if (targetProject === undefined) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: `Target project "${args.targetProjectQuery}" was not found.`,
      });
    }

    const sourceProject = projects.find((p) => p.id === sourceThread.projectId);
    const sourceProjectName = sourceProject?.name ?? sourceThread.projectId;

    // A failed lookup must stop the move: counting it as zero would let the
    // archive or delete below take child threads or files with it.
    const [summary, forks, background, storage] = await Promise.all([
      bb.sdk.threads.childSummary({ threadId: sourceThread.id }),
      bb.sdk.threads.list({
        sourceThreadId: sourceThread.id,
        includeHidden: true,
        archived: false,
        limit: 200,
      }),
      bb.sdk.threads.experimental_backgroundTasks.list({
        threadId: sourceThread.id,
      }),
      originalAction === "delete"
        ? bb.sdk.threads.storageFiles({ threadId: sourceThread.id })
        : null,
    ]);
    const childThreadCount = summary.unarchivedDescendantCount;
    const sideChatCount = forks.filter(
      (t) => t.visibility === "hidden",
    ).length;
    const backgroundTaskCount = background.backgroundTasks.filter(
      (task) => task.taskStatus === "running" || task.taskStatus === "pending",
    ).length;
    const storageFileCount = storage === null ? null : storage.files.length;

    const queuedMessageCount = sourceThread.queuedMessageCount ?? 0;

    // ── Gate 1: Pre-move verification ──
    const gate1 = verifyPreMove({
      sourceThread,
      targetProject,
      childThreadCount,
      sideChatCount,
      queuedMessageCount,
      backgroundTaskCount,
      storageFileCount,
      originalAction,
    });
    if (!gate1.passed) {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: formatFailedGate("pre-move", gate1.checks),
      });
    }

    const warnings: string[] = [];
    if (sideChatCount > 0 && originalAction === "archive") {
      warnings.push(
        `${sideChatCount} side chat(s) remain attached to the archived original thread.`,
      );
    }

    // ── Export & parse source archive ──
    let exportedBytes: Uint8Array;
    try {
      exportedBytes = await bb.sdk.threads.experimental_export({
        threadId: sourceThread.id,
      });
    } catch (error) {
      toRpcRefusal(error, `Could not export thread ${sourceThread.id}.`);
    }

    let sourceArchive;
    try {
      sourceArchive = await parseThreadArchive(exportedBytes);
    } catch (error) {
      toRpcRefusal(
        error,
        `Exported archive for thread ${sourceThread.id} failed integrity parsing.`,
      );
    }

    const targetEnvironmentId = await resolveTargetEnvironmentId({
      sourceEnvironmentId: sourceThread.environmentId,
      targetProjectId: targetProject.id,
    });
    const now = Date.now();
    const plan: ThreadMovePlan = {
      newThreadId: generateBbThreadId(),
      targetProjectId: targetProject.id,
      targetProjectName: targetProject.name,
      sourceEnvironmentId: sourceThread.environmentId,
      targetEnvironmentId,
      now,
    };

    const { archive: rewrittenArchive } = rewriteThreadArchive(
      sourceArchive,
      plan,
    );
    const rewrittenBytes = await serializeThreadArchive(rewrittenArchive);

    // ── Gate 2: Re-parse & verify rewritten archive integrity ──
    const gate2 = await verifyRewrittenArchive(
      sourceArchive,
      rewrittenBytes,
      plan,
    );
    if (!gate2.report.passed || gate2.reparsed === null) {
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: formatFailedGate("archive-integrity", gate2.report.checks),
      });
    }

    if (dryRun) {
      return {
        dryRun: true,
        sourceThreadId: sourceThread.id,
        targetThreadId: plan.newThreadId,
        sourceProjectId: sourceThread.projectId,
        sourceProjectName,
        targetProjectId: targetProject.id,
        targetProjectName: targetProject.name,
        targetEnvironmentId,
        warnings,
        originalAction,
        originalDispositionApplied: "dry-run",
        eventCount: sourceArchive.events.length,
        attachmentCount: sourceArchive.attachments.length,
        verification: {
          passed: true,
          gates: [gate1, gate2.report],
        },
      };
    }

    const threadId = sourceThread.id;
    const lastSequence = sourceArchive.events.at(-1)?.sequence ?? null;
    async function rollback(message: string): Promise<never> {
      const cleanup = await discardUnusedCopy(
        plan.newThreadId,
        threadId,
        lastSequence,
        message,
        rewrittenArchive.events,
      ).catch((error: unknown) => {
        if (error instanceof experimental_PluginRpcRefusal) throw error;
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `${message} BB could not check copy ${plan.newThreadId} and will retry cleanup automatically. ${error instanceof Error ? error.message : String(error)}`,
        });
      });
      const detail = {
        kept: `BB kept copy ${plan.newThreadId} to protect its history. Check both threads before retrying.`,
        removed: "The unused copy was removed. Retry once the original is idle.",
        missing: "No copy was found. BB will check again for a late import.",
      };
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: `${message} ${detail[cleanup]}`,
      });
    }

    // ── Import verified archive into destination project ──
    db.prepare(
      `INSERT INTO pending_imports
         (copy_thread_id, source_thread_id, last_sequence, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(plan.newThreadId, threadId, lastSequence, now);
    let importResult;
    try {
      importResult = await bb.sdk.threads.experimental_import({
        file: rewrittenBytes,
      });
    } catch (error) {
      return rollback(
        `Import failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // ── Gate 3: Post-import live verification before touching original ──
    let gate3;
    try {
      const [importedThread, importedNewest, sourceNow, sourceNewest] =
        await Promise.all([
          bb.sdk.threads.get({ threadId: plan.newThreadId }),
          newestSequence(plan.newThreadId),
          bb.sdk.threads.get({ threadId: sourceThread.id }),
          newestSequence(sourceThread.id),
        ]);
      gate3 = verifyImportedThread({
        plan,
        expectedEventCount: sourceArchive.events.length,
        expectedLastSequence: lastSequence,
        expectedProviderId: sourceThread.providerId,
        expectedTitle: sourceThread.title,
        importResult,
        importedThread,
        importedNewestSequence: importedNewest,
        sourceNow: { status: sourceNow.status, newestSequence: sourceNewest },
      });
    } catch (error) {
      const message = `Could not verify the imported thread: ${error instanceof Error ? error.message : String(error)}`;
      return rollback(message);
    }
    if (!gate3.passed) {
      return rollback(formatFailedGate("post-import", gate3.checks));
    }

    // BB transfers session identity on import, but the old runtime can still
    // own the writer. Confirm release before either archive or deletion.
    async function ensureSourceSettled() {
      const [original, tasks, sequence] = await Promise.all([
        bb.sdk.threads.get({ threadId }),
        bb.sdk.threads.experimental_backgroundTasks.list({ threadId }),
        newestSequence(threadId),
      ]);
      if (
        sequence !== lastSequence ||
        (original.status !== "idle" && original.status !== "error") ||
        (original.queuedMessageCount ?? 0) > 0 ||
        tasks.backgroundTasks.some(
          (task) => task.taskStatus === "running" || task.taskStatus === "pending",
        )
      ) {
        throw new Error("The original changed or has pending work.");
      }
    }
    try {
      await ensureSourceSettled();
      const stopped = await bb.sdk.threads.stop({ threadId });
      if (
        stopped.progress !== "complete" ||
        (stopped.status !== "idle" && stopped.status !== "error")
      ) {
        throw new Error(`BB reported ${stopped.status} (${stopped.progress}).`);
      }
      await ensureSourceSettled();
    } catch (error) {
      const message = `Could not confirm session release for ${threadId}. ${error instanceof Error ? error.message : String(error)}`;
      return rollback(message);
    }

    // From here the copy is good, so cleanup must never remove it.
    forgetPendingImport(plan.newThreadId);

    // ── All 3 verification gates passed: apply original thread disposition ──
    let originalDispositionApplied: "archived" | "deleted" | "failed" =
      originalAction === "archive" ? "archived" : "deleted";
    try {
      if (originalAction === "archive") {
        await bb.sdk.threads.archive({ threadId: sourceThread.id });
      } else {
        await bb.sdk.threads.delete({
          threadId: sourceThread.id,
          childThreadsConfirmed: false,
        });
      }
    } catch (error) {
      originalDispositionApplied = "failed";
      warnings.push(
        `Move succeeded and verified, but ${originalAction} of the original thread failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const result: MoveThreadResult = {
      dryRun: false,
      sourceThreadId: sourceThread.id,
      targetThreadId: plan.newThreadId,
      sourceProjectId: sourceThread.projectId,
      sourceProjectName,
      targetProjectId: targetProject.id,
      targetProjectName: targetProject.name,
      targetEnvironmentId,
      warnings,
      originalAction,
      originalDispositionApplied,
      eventCount: sourceArchive.events.length,
      attachmentCount: sourceArchive.attachments.length,
      verification: {
        passed: true,
        gates: [gate1, gate2.report, gate3],
      },
    };

    try {
      recordHistory(result, now);
    } catch (error) {
      warnings.push(
        `The move succeeded but was not added to the history: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    bb.log.info(
      `Moved thread ${result.sourceThreadId} (${result.sourceProjectId}) -> ${result.targetThreadId} (${result.targetProjectId}), ${result.eventCount} events verified, original ${result.originalDispositionApplied}`,
    );

    return result;
  }

  bb.rpc.register(rpcContract, {
    async move_listProjects() {
      const [projects, currentSettings] = await Promise.all([
        listAllProjects(),
        settings.get(),
      ]);
      const defaultOriginalAction: OriginalThreadAction =
        originalActionSchema.safeParse(currentSettings.defaultOriginalAction)
          .success
          ? (currentSettings.defaultOriginalAction as OriginalThreadAction)
          : "archive";
      return {
        projects: projects.map((project) => ({
          id: project.id,
          name: project.name,
          kind: project.kind,
        })),
        defaultOriginalAction,
      };
    },

    async move_thread({ threadId, targetProjectId, originalAction, dryRun }) {
      return executeVerifiedMove({
        threadId,
        targetProjectQuery: targetProjectId,
        originalAction,
        dryRun,
      });
    },

    async move_history(input) {
      return { entries: listHistory(input?.limit ?? 30) };
    },
  });

  const usage = [
    "Usage:",
    "  bb move-thread move <thread-id> <project-id-or-name> [--original archive|delete] [--dry-run] [--json]",
    "  bb move-thread projects [--json]",
    "  bb move-thread history [--limit N] [--json]",
  ].join("\n");

  bb.cli.register({
    name: "move-thread",
    summary:
      "Move BB conversations between projects with multi-stage verification",
    commands: [
      {
        name: "move",
        summary:
          "Move a thread to another project (verified export/rewrite/import)",
        usage:
          "bb move-thread move <thread-id> <project-id-or-name> [--original archive|delete] [--dry-run] [--json]",
      },
      {
        name: "projects",
        summary: "List destination projects (including Personal)",
        usage: "bb move-thread projects [--json]",
      },
      {
        name: "history",
        summary: "Show recent verified thread moves",
        usage: "bb move-thread history [--limit N] [--json]",
      },
    ],
    async run(argv) {
      let json = false;
      let dryRun = false;
      let originalAction: OriginalThreadAction | undefined;
      let limit = 20;
      const positionals: string[] = [];

      for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i]!;
        if (arg === "--json") {
          json = true;
        } else if (arg === "--dry-run") {
          dryRun = true;
        } else if (arg === "--original" && i + 1 < argv.length) {
          const parsed = originalActionSchema.safeParse(argv[i + 1]);
          if (!parsed.success) {
            return {
              exitCode: 1,
              stderr: `Invalid --original value "${argv[i + 1]}". Expected archive or delete.`,
            };
          }
          originalAction = parsed.data;
          i += 1;
        } else if (arg.startsWith("--original=")) {
          const value = arg.slice("--original=".length);
          const parsed = originalActionSchema.safeParse(value);
          if (!parsed.success) {
            return {
              exitCode: 1,
              stderr: `Invalid --original value "${value}". Expected archive or delete.`,
            };
          }
          originalAction = parsed.data;
        } else if (arg === "--limit" && i + 1 < argv.length) {
          const n = Number(argv[i + 1]);
          if (!Number.isInteger(n) || n < 1 || n > 100) {
            return {
              exitCode: 1,
              stderr: "--limit must be an integer 1..100.",
            };
          }
          limit = n;
          i += 1;
        } else {
          positionals.push(arg);
        }
      }

      const [command, ...args] = positionals;
      const reply = (value: unknown, text: string) => ({
        exitCode: 0,
        stdout: json ? JSON.stringify(value) : text,
      });

      switch (command) {
        case undefined:
        case "help":
        case "--help":
          return { exitCode: 0, stdout: usage };

        case "projects": {
          const projects = await listAllProjects();
          const lines = projects.map((p) => `${p.id}\t${p.name}\t(${p.kind})`);
          return reply(
            projects.map((p) => ({ id: p.id, name: p.name, kind: p.kind })),
            lines.join("\n"),
          );
        }

        case "history": {
          const entries = listHistory(limit);
          const lines = entries.map(
            (entry) =>
              `${entry.sourceThreadId} -> ${entry.targetThreadId}\t${entry.sourceProjectName} -> ${entry.targetProjectName}\t${entry.eventCount} events (${entry.originalAction})`,
          );
          return reply(
            entries,
            entries.length === 0
              ? "No thread moves recorded yet."
              : lines.join("\n"),
          );
        }

        case "move": {
          const threadId = args[0]?.trim() ?? "";
          const targetProjectQuery = args.slice(1).join(" ").trim();
          if (threadId.length === 0 || targetProjectQuery.length === 0) break;
          try {
            const result = await executeVerifiedMove({
              threadId,
              targetProjectQuery,
              originalAction,
              dryRun,
            });
            const gateLines = result.verification.gates.map(
              (gate) =>
                `  [${gate.passed ? "PASS" : "FAIL"}] ${gate.gate}: ${gate.checks.length} checks passed`,
            );
            const warningLines = result.warnings.map(
              (warning) => `  [WARN] ${warning}`,
            );
            const summary = [
              dryRun
                ? `Dry-run verified: ${result.sourceThreadId} -> ${result.targetProjectName} (${result.targetProjectId})`
                : `Moved ${result.sourceThreadId} -> ${result.targetThreadId} in "${result.targetProjectName}" (${result.targetProjectId})`,
              `  Events: ${result.eventCount}, Attachments: ${result.attachmentCount}`,
              `  Original thread: ${result.originalDispositionApplied}`,
              ...gateLines,
              ...warningLines,
            ].join("\n");
            return reply(result, summary);
          } catch (error) {
            return {
              exitCode: 1,
              stderr: error instanceof Error ? error.message : String(error),
            };
          }
        }
      }

      return { exitCode: 1, stderr: usage };
    },
  });
}
