import { describe, expect, it } from "vitest";
import {
  SESSION_IDENTITY_EVENT_TYPE,
  ThreadArchiveError,
  generateBbThreadId,
  isValidBbThreadId,
  parseThreadArchive,
  rewriteThreadArchive,
  serializeThreadArchive,
  type ParsedThreadArchive,
} from "./thread-archive.js";
import { verifyRewrittenArchive } from "./verification.js";

function makeSampleArchive(): ParsedThreadArchive {
  return {
    header: {
      archivedAt: null,
      createdAt: 1_700_000_000_000,
      exportedAt: 1_700_000_100_000,
      projectId: "proj_personal",
      projectName: "Personal",
      providerId: "claude-code",
      threadId: "thr_23456789ab",
      title: "Migrate parser",
    },
    seekTable: {
      formatVersion: 1,
      frames: [],
      headerBytes: 1,
      lastSequence: 2,
      rawBytes: 0,
      rows: 2,
      threadId: "thr_23456789ab",
    },
    tables: [
      {
        table: "threads",
        values: {
          id: "thr_23456789ab",
          project_id: "proj_personal",
          environment_id: "env_old",
          parent_thread_id: "thr_parent1234",
          provider_id: "claude-code",
          title: "Migrate parser",
          status: "idle",
          section_id: null,
          visibility: "visible",
        },
      },
      {
        table: "prompt_history_entries",
        values: {
          id: "phe_orig_1",
          project_id: "proj_personal",
          thread_id: "thr_23456789ab",
          scope: "thread",
          request_sequence: 1,
          input: "[]",
          created_at: 1_700_000_000_000,
        },
      },
      {
        table: "thread_search_segments",
        values: {
          id: "thr_23456789ab:message:1",
          thread_id: "thr_23456789ab",
          source_kind: "message",
          source_key: "1",
          source_seq: 1,
          text: "hello",
          created_at: 1_700_000_000_000,
          updated_at: 1_700_000_000_000,
        },
      },
      {
        table: "thread_plugin_metadata",
        values: {
          thread_id: "thr_23456789ab",
          plugin_id: "btw",
          metadata_json: '{"role":"main"}',
        },
      },
    ],
    events: [
      {
        id: "evt_old_1",
        threadId: "thr_23456789ab",
        environmentId: "env_old",
        scopeKind: "thread",
        turnId: "turn_1",
        providerThreadId: "prov_sess_xyz",
        sequence: 1,
        type: SESSION_IDENTITY_EVENT_TYPE,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: '{"ok":true}',
        dataAsObject: true,
        createdAt: 1_700_000_001_000,
      },
      {
        id: "evt_old_2",
        threadId: "thr_23456789ab",
        environmentId: "env_old",
        scopeKind: "turn",
        turnId: "turn_1",
        providerThreadId: "prov_sess_xyz",
        sequence: 2,
        type: "item/completed",
        itemId: "cmd_1",
        itemKind: "toolCall",
        parentToolCallId: null,
        data: '{"value":1.0}',
        dataAsObject: false,
        createdAt: 1_700_000_002_000,
      },
    ],
    retained: [
      {
        eventId: "evt_old_2",
        outputPath: "aggregatedOutput",
        value: "full stdout",
        expiresAt: 1_800_000_000_000,
      },
    ],
    attachments: [
      {
        storedPath: "attachments/a.txt",
        originalName: "a.txt",
        mimeType: "text/plain",
        sizeBytes: 11,
        parts: 1,
      },
    ],
    attachmentParts: [
      {
        storedPath: "attachments/a.txt",
        index: 0,
        data: Buffer.from("hello world", "utf8"),
      },
    ],
  };
}

describe("thread-archive codec & verification", () => {
  it("generates valid BB thread IDs", () => {
    for (let i = 0; i < 20; i += 1) {
      const id = generateBbThreadId();
      expect(isValidBbThreadId(id)).toBe(true);
    }
  });

  it("round-trips serialize -> parse and rejects checksum tampering", async () => {
    const sample = makeSampleArchive();
    const bytes = await serializeThreadArchive(sample);
    const parsed = await parseThreadArchive(bytes);

    expect(parsed.header.threadId).toBe(sample.header.threadId);
    expect(parsed.header.projectId).toBe("proj_personal");
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[1]?.data).toBe('{"value":1.0}');
    expect(parsed.retained).toHaveLength(1);
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachmentParts[0]?.data.toString("utf8")).toBe(
      "hello world",
    );

    // Flip a byte inside the first content frame to confirm SHA-256 verification catches it.
    const tampered = new Uint8Array(bytes);
    const frameOffset = parsed.seekTable.frames[0]!.offset;
    tampered[frameOffset + 2] = tampered[frameOffset + 2]! ^ 0xff;
    await expect(parseThreadArchive(tampered)).rejects.toThrow(
      ThreadArchiveError,
    );
  });

  it("rewrites project, thread ID, PKs, session ownership, and environment while passing Gate 2 verification", async () => {
    const sourceBytes = await serializeThreadArchive(makeSampleArchive());
    const source = await parseThreadArchive(sourceBytes);
    const plan = {
      newThreadId: generateBbThreadId(),
      targetProjectId: "proj_target123",
      targetProjectName: "bb-plugins",
      sourceEnvironmentId: "env_old",
      targetEnvironmentId: "env_new",
      now: 1_700_000_500_000,
    };

    const { archive: rewritten } = rewriteThreadArchive(source, plan);
    const rewrittenBytes = await serializeThreadArchive(rewritten);
    const gate2 = await verifyRewrittenArchive(source, rewrittenBytes, plan);

    expect(gate2.report.passed).toBe(true);
    expect(gate2.reparsed).not.toBeNull();
    const reparsed = gate2.reparsed!;
    expect(reparsed.header.projectId).toBe("proj_target123");
    expect(reparsed.header.threadId).toBe(plan.newThreadId);

    const threadRow = reparsed.tables.find((row) => row.table === "threads");
    expect(threadRow?.values.parent_thread_id).toBeNull();
    expect(threadRow?.values.environment_id).toBe("env_new");
    expect(threadRow?.values.project_id).toBe("proj_target123");

    const promptRow = reparsed.tables.find(
      (row) => row.table === "prompt_history_entries",
    );
    expect(promptRow?.values.id).not.toBe("phe_orig_1");
    expect(promptRow?.values.project_id).toBe("proj_target123");

    const segmentRow = reparsed.tables.find(
      (row) => row.table === "thread_search_segments",
    );
    expect(segmentRow?.values.id).toBe(`${plan.newThreadId}:message:1`);

    expect(reparsed.events[0]?.createdAt).toBe(
      source.events[0]!.createdAt - 1,
    );
    expect(reparsed.retained[0]?.eventId).toBe(reparsed.events[1]?.id);
  });
});
