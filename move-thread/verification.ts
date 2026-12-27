import { createHash } from "node:crypto";
import type {
  OriginalThreadAction,
  VerificationCheck,
  VerificationGateReport,
} from "./move-schemas.js";
import {
  SESSION_IDENTITY_EVENT_TYPE,
  THREAD_FILE_TABLES,
  isValidBbThreadId,
  parseThreadArchive,
  type ParsedThreadArchive,
  type ThreadMovePlan,
} from "./thread-archive.js";

export interface PreMoveInput {
  sourceThread: {
    id: string;
    projectId: string;
    providerId: string;
    status: string;
    deletedAt: number | null;
    title: string | null;
    visibility: string;
  };
  targetProject: {
    id: string;
    name: string;
  };
  childThreadCount: number;
  sideChatCount: number;
  queuedMessageCount: number;
  backgroundTaskCount: number;
  /** Null when not checked: storage only matters when the original is deleted. */
  storageFileCount: number | null;
  originalAction: OriginalThreadAction;
}

export interface PostImportCheckInput {
  plan: ThreadMovePlan;
  expectedEventCount: number;
  expectedLastSequence: number | null;
  expectedProviderId: string;
  expectedTitle: string | null;
  importResult: {
    threadId: string;
    rows: number;
  };
  importedThread: {
    id: string;
    projectId: string;
    providerId: string;
    deletedAt: number | null;
    environmentId: string | null;
    title: string | null;
  };
  importedNewestSequence: number | null;
  /** The original, read again after the import. */
  sourceNow: { status: string; newestSequence: number | null };
}

function buildGate(
  gate: VerificationGateReport["gate"],
  checks: VerificationCheck[],
): VerificationGateReport {
  return {
    gate,
    passed: checks.every((check) => check.passed),
    checks,
  };
}

/** Gate 1: Verify source thread and target project preconditions before exporting. */
export function verifyPreMove(input: PreMoveInput): VerificationGateReport {
  const checks: VerificationCheck[] = [];

  checks.push({
    name: "source-not-deleted",
    passed: input.sourceThread.deletedAt === null,
    detail:
      input.sourceThread.deletedAt === null
        ? `Source thread ${input.sourceThread.id} is live`
        : `Source thread ${input.sourceThread.id} is deleted`,
  });

  checks.push({
    name: "distinct-projects",
    passed: input.sourceThread.projectId !== input.targetProject.id,
    detail:
      input.sourceThread.projectId !== input.targetProject.id
        ? `${input.sourceThread.projectId} -> ${input.targetProject.id}`
        : `Thread is already in project "${input.targetProject.name}" (${input.targetProject.id})`,
  });

  const settled =
    input.sourceThread.status === "idle" ||
    input.sourceThread.status === "error";
  checks.push({
    name: "source-not-running",
    passed: settled,
    detail: settled
      ? `Source thread status is ${input.sourceThread.status}`
      : `Source thread is ${input.sourceThread.status}; wait for it to finish or stop it first`,
  });

  checks.push({
    name: "source-visible",
    passed: input.sourceThread.visibility === "visible",
    detail:
      input.sourceThread.visibility === "visible"
        ? "Source thread is a regular thread"
        : "Hidden threads such as side chats belong to their main thread and cannot be moved",
  });

  // Queued messages are not part of a thread file, so moving would lose them.
  checks.push({
    name: "no-queued-messages",
    passed: input.queuedMessageCount === 0,
    detail:
      input.queuedMessageCount === 0
        ? "No queued messages or retries"
        : `Thread has ${input.queuedMessageCount} queued message(s) or retries; send or delete them first`,
  });

  checks.push({
    name: "no-background-tasks",
    passed: input.backgroundTaskCount === 0,
    detail:
      input.backgroundTaskCount === 0
        ? "No running background tasks"
        : `Thread has ${input.backgroundTaskCount} running background task(s); stop them first`,
  });

  // Archiving or deleting a thread cascades to its children.
  checks.push({
    name: "no-child-threads",
    passed: input.childThreadCount === 0,
    detail:
      input.childThreadCount === 0
        ? "No child threads affected"
        : `Thread has ${input.childThreadCount} child thread(s) that would be ${input.originalAction}d with the original; archive or detach them first`,
  });

  const losesSideChats =
    input.originalAction === "delete" && input.sideChatCount > 0;
  checks.push({
    name: "side-chats-safe",
    passed: !losesSideChats,
    detail: losesSideChats
      ? `Deleting the original would delete ${input.sideChatCount} side chat(s); archive it instead`
      : `${input.sideChatCount} side chat(s) stay with the original`,
  });

  const losesStorage = (input.storageFileCount ?? 0) > 0;
  checks.push({
    name: "thread-storage-safe",
    passed: !losesStorage,
    detail: losesStorage
      ? `Deleting the original would delete ${input.storageFileCount} thread storage file(s); archive it instead`
      : "No thread storage files would be deleted",
  });

  return buildGate("pre-move", checks);
}

/** Gate 2: Re-parse serialized bytes and verify every archive & rewrite invariant. */
export async function verifyRewrittenArchive(
  source: ParsedThreadArchive,
  rewrittenBytes: Uint8Array,
  plan: ThreadMovePlan,
): Promise<{
  report: VerificationGateReport;
  reparsed: ParsedThreadArchive | null;
}> {
  const checks: VerificationCheck[] = [];
  let reparsed: ParsedThreadArchive;
  try {
    reparsed = await parseThreadArchive(rewrittenBytes);
    checks.push({
      name: "archive-checksums-and-format",
      passed: true,
      detail: `Re-parsed ${rewrittenBytes.byteLength} bytes across ${reparsed.seekTable.frames.length} zstd frame(s) with valid SHA-256 checksums`,
    });
  } catch (error) {
    checks.push({
      name: "archive-checksums-and-format",
      passed: false,
      detail: error instanceof Error ? error.message : String(error),
    });
    return { report: buildGate("archive-integrity", checks), reparsed: null };
  }

  checks.push({
    name: "target-identity",
    passed:
      isValidBbThreadId(reparsed.header.threadId) &&
      reparsed.header.threadId === plan.newThreadId &&
      reparsed.header.projectId === plan.targetProjectId &&
      reparsed.header.threadId !== source.header.threadId,
    detail: `New thread ${reparsed.header.threadId} targeted at project ${reparsed.header.projectId}`,
  });

  checks.push({
    name: "event-count-preserved",
    passed: reparsed.events.length === source.events.length,
    detail: `${reparsed.events.length} of ${source.events.length} event(s) preserved`,
  });

  // Everything except the IDs being rewritten must survive byte for byte.
  const eventDigest = (archive: ParsedThreadArchive): string => {
    const hash = createHash("sha256");
    for (const event of archive.events) {
      const identity = event.type === SESSION_IDENTITY_EVENT_TYPE;
      hash.update(
        JSON.stringify([
          event.sequence,
          event.type,
          event.scopeKind,
          event.turnId,
          event.itemId,
          event.itemKind,
          event.parentToolCallId,
          event.providerThreadId,
          identity ? null : event.createdAt,
          event.data,
        ]),
      );
    }
    return hash.digest("hex");
  };
  const contentEqual = eventDigest(source) === eventDigest(reparsed);
  checks.push({
    name: "event-content-preserved",
    passed: contentEqual,
    detail: contentEqual
      ? "Event content is identical (SHA-256)"
      : "Event content changed during rewrite",
  });

  const sourceFirstSeq = source.events[0]?.sequence ?? null;
  const sourceLastSeq = source.events.at(-1)?.sequence ?? null;
  const nextFirstSeq = reparsed.events[0]?.sequence ?? null;
  const nextLastSeq = reparsed.events.at(-1)?.sequence ?? null;
  checks.push({
    name: "sequence-range-preserved",
    passed:
      sourceFirstSeq === nextFirstSeq &&
      sourceLastSeq === nextLastSeq &&
      reparsed.seekTable.lastSequence === sourceLastSeq,
    detail:
      sourceLastSeq === null
        ? "No events (empty sequence range)"
        : `Sequences ${nextFirstSeq}..${nextLastSeq} preserved`,
  });

  const sourceEventIds = new Set(source.events.map((e) => e.id));
  const nextEventIds = new Set(reparsed.events.map((e) => e.id));
  const overlappingEventIds = [...nextEventIds].filter((id) =>
    sourceEventIds.has(id),
  );
  checks.push({
    name: "event-ids-disjoint",
    passed:
      nextEventIds.size === reparsed.events.length &&
      overlappingEventIds.length === 0,
    detail:
      overlappingEventIds.length === 0
        ? `All ${nextEventIds.size} rewritten event ID(s) are unique and disjoint from source`
        : `${overlappingEventIds.length} event ID collision(s) detected`,
  });

  const danglingRetained = reparsed.retained.filter(
    (item) => !nextEventIds.has(item.eventId),
  );
  checks.push({
    name: "retained-outputs-resolved",
    passed:
      reparsed.retained.length === source.retained.length &&
      danglingRetained.length === 0,
    detail:
      danglingRetained.length === 0
        ? `${reparsed.retained.length} retained output(s) linked to rewritten event IDs`
        : `${danglingRetained.length} dangling retained output reference(s)`,
  });

  const countByTable = (archive: ParsedThreadArchive) => {
    const counts = new Map<string, number>();
    for (const table of THREAD_FILE_TABLES) counts.set(table, 0);
    for (const row of archive.tables) {
      counts.set(row.table, (counts.get(row.table) ?? 0) + 1);
    }
    return counts;
  };
  const sourceCounts = countByTable(source);
  const nextCounts = countByTable(reparsed);
  const tableCountMismatches = THREAD_FILE_TABLES.filter(
    (table) => sourceCounts.get(table) !== nextCounts.get(table),
  );
  const hasThreadsRow = (nextCounts.get("threads") ?? 0) === 1;
  checks.push({
    name: "table-rows-preserved",
    passed: hasThreadsRow && tableCountMismatches.length === 0,
    detail:
      hasThreadsRow && tableCountMismatches.length === 0
        ? `All ${reparsed.tables.length} metadata/table row(s) preserved across ${THREAD_FILE_TABLES.length} tables`
        : `Table row mismatch in: ${tableCountMismatches.join(", ") || "threads"}`,
  });

  // Verify prompt_history_entries & thread_search_segments got disjoint fresh PKs.
  const sourceRowIds = new Set(
    source.tables
      .filter(
        (r) =>
          r.table === "prompt_history_entries" ||
          r.table === "thread_search_segments",
      )
      .map((r) => `${r.table}:${String(r.values.id)}`),
  );
  const nextRowIds = reparsed.tables
    .filter(
      (r) =>
        r.table === "prompt_history_entries" ||
        r.table === "thread_search_segments",
    )
    .map((r) => `${r.table}:${String(r.values.id)}`);
  const pkCollision = nextRowIds.some((id) => sourceRowIds.has(id));
  checks.push({
    name: "table-primary-keys-disjoint",
    passed: !pkCollision && new Set(nextRowIds).size === nextRowIds.length,
    detail: !pkCollision
      ? `${nextRowIds.length} secondary table primary key(s) regenerated cleanly`
      : "Secondary table primary key collision detected",
  });

  const sourceProviderThreads = new Set(
    source.events
      .map((e) => e.providerThreadId)
      .filter((id): id is string => id !== null),
  );
  const nextProviderThreads = new Set(
    reparsed.events
      .map((e) => e.providerThreadId)
      .filter((id): id is string => id !== null),
  );
  const sessionsEqual =
    sourceProviderThreads.size === nextProviderThreads.size &&
    [...sourceProviderThreads].every((id) => nextProviderThreads.has(id));
  checks.push({
    name: "provider-sessions-preserved",
    passed: sessionsEqual,
    detail: sessionsEqual
      ? `${nextProviderThreads.size} provider session ID(s) preserved for resumption`
      : "Provider session IDs diverged during rewrite",
  });

  // BB resumes a session only for the thread holding its oldest identity event.
  const earliestIdentity = (archive: ParsedThreadArchive) => {
    const earliest = new Map<string, number>();
    for (const event of archive.events) {
      if (event.type !== SESSION_IDENTITY_EVENT_TYPE) continue;
      if (event.providerThreadId === null) continue;
      earliest.set(
        event.providerThreadId,
        Math.min(
          earliest.get(event.providerThreadId) ?? Infinity,
          event.createdAt,
        ),
      );
    }
    return earliest;
  };
  const sourceIdentity = earliestIdentity(source);
  const nextIdentity = earliestIdentity(reparsed);
  const ownershipMoves = [...sourceIdentity].every(
    ([session, createdAt]) =>
      (nextIdentity.get(session) ?? Infinity) < createdAt,
  );
  checks.push({
    name: "session-ownership-transferred",
    passed: ownershipMoves,
    detail: ownershipMoves
      ? `${sourceIdentity.size} provider session(s) will belong to the moved thread`
      : "The moved thread would not own its provider session and could not continue",
  });

  const attachmentDigest = (archive: ParsedThreadArchive): string => {
    const hash = createHash("sha256");
    for (const att of archive.attachments) {
      hash.update(
        JSON.stringify([
          att.storedPath,
          att.originalName,
          att.mimeType,
          att.sizeBytes,
          att.parts,
        ]),
      );
      const parts = archive.attachmentParts
        .filter((part) => part.storedPath === att.storedPath)
        .sort((a, b) => a.index - b.index);
      for (const part of parts) hash.update(part.data);
    }
    return hash.digest("hex");
  };
  const attachmentsEqual =
    source.attachments.length === reparsed.attachments.length &&
    attachmentDigest(source) === attachmentDigest(reparsed);
  checks.push({
    name: "attachments-intact",
    passed: attachmentsEqual,
    detail: attachmentsEqual
      ? `${reparsed.attachments.length} attachment(s) verified`
      : "Attachment manifest or byte counts changed during rewrite",
  });

  return { report: buildGate("archive-integrity", checks), reparsed };
}

/** Gate 3: Verify the newly imported live thread in BB before modifying the original. */
export function verifyImportedThread(
  input: PostImportCheckInput,
): VerificationGateReport {
  const checks: VerificationCheck[] = [];

  checks.push({
    name: "imported-environment",
    passed:
      input.importedThread.environmentId === input.plan.targetEnvironmentId,
    detail: `Working environment is ${input.importedThread.environmentId ?? "none"}`,
  });

  checks.push({
    name: "import-row-count",
    passed:
      input.importResult.threadId === input.plan.newThreadId &&
      input.importResult.rows === input.expectedEventCount,
    detail: `Imported thread ${input.importResult.threadId} with ${input.importResult.rows}/${input.expectedEventCount} event row(s)`,
  });

  checks.push({
    name: "imported-in-target-project",
    passed:
      input.importedThread.id === input.plan.newThreadId &&
      input.importedThread.projectId === input.plan.targetProjectId &&
      input.importedThread.deletedAt === null,
    detail: `Live thread ${input.importedThread.id} resides in project ${input.importedThread.projectId}`,
  });

  checks.push({
    name: "imported-provider-and-title",
    passed:
      input.importedThread.providerId === input.expectedProviderId &&
      input.importedThread.title === input.expectedTitle,
    detail: `Provider ${input.importedThread.providerId}, title ${JSON.stringify(input.importedThread.title)}`,
  });

  checks.push({
    name: "imported-latest-sequence",
    passed:
      input.expectedEventCount === 0
        ? true
        : input.importedNewestSequence === input.expectedLastSequence,
    detail:
      input.expectedEventCount === 0
        ? "No events to compare"
        : `Latest event sequence ${input.importedNewestSequence} (expected ${input.expectedLastSequence})`,
  });

  // A message sent to the original after the export is missing from the copy.
  const sourceUnchanged =
    (input.sourceNow.status === "idle" || input.sourceNow.status === "error") &&
    input.sourceNow.newestSequence === input.expectedLastSequence;
  checks.push({
    name: "source-unchanged-during-move",
    passed: sourceUnchanged,
    detail: sourceUnchanged
      ? "The original did not change while it was moved"
      : "The original changed while it was being moved; try again",
  });

  return buildGate("post-import", checks);
}
