import { createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { z } from "zod";

const zstdCompress = promisify(zlib.zstdCompress);
const zstdDecompress = promisify(zlib.zstdDecompress);

const ZSTD_LEVEL = 9;
const SKIPPABLE_FRAME_MAGIC = 0x184d2a5e;
const SEEK_TRAILER_MAGIC = "BBHSEEK1";
const SEEK_TRAILER_BYTES = 4 + SEEK_TRAILER_MAGIC.length;
const THREAD_FILE_FORMAT = "bb.thread";
const THREAD_FILE_FORMAT_VERSION = 1;
const HEADER_MAX_RAW_BYTES = 1024 * 1024;
const FRAME_TARGET_RAW_BYTES = 1024 * 1024;

export const GENERATED_ID_ALPHABET = "23456789abcdefghijkmnpqrstuvwxyz";
export const GENERATED_ID_SUFFIX_LENGTH = 10;

export const THREAD_FILE_TABLES = [
  "threads",
  "thread_plugin_metadata",
  "thread_tabs",
  "prompt_history_entries",
  "thread_search_segments",
  "thread_conversation_outlines",
  "thread_dynamic_context_file_states",
] as const;

export type ThreadFileTable = (typeof THREAD_FILE_TABLES)[number];
export type ThreadFileValue = string | number | null;

export interface ThreadFileHeader {
  archivedAt: number | null;
  createdAt: number;
  exportedAt: number;
  projectId: string;
  projectName: string | null;
  providerId: string;
  threadId: string;
  title: string | null;
}

export interface ThreadFileFrameEntry {
  compressedBytes: number;
  firstSequence: number;
  lastSequence: number;
  offset: number;
  rawBytes: number;
  rows: number;
  sha256: string;
}

export interface ThreadFileSeekTable {
  formatVersion: number;
  frames: ThreadFileFrameEntry[];
  headerBytes: number;
  lastSequence: number | null;
  rawBytes: number;
  rows: number;
  threadId: string;
}

export interface ThreadArchiveEvent {
  createdAt: number;
  data: string;
  dataAsObject: boolean;
  environmentId: string | null;
  id: string;
  itemId: string | null;
  itemKind: string | null;
  parentToolCallId: string | null;
  providerThreadId: string | null;
  scopeKind: string;
  sequence: number;
  threadId: string;
  turnId: string | null;
  type: string;
}

export interface ThreadArchiveRetained {
  eventId: string;
  expiresAt: number;
  outputPath: string;
  value: string;
}

export interface ThreadArchiveTableRow {
  table: ThreadFileTable;
  values: Record<string, ThreadFileValue>;
}

export interface ThreadArchiveAttachment {
  mimeType: string | null;
  originalName: string;
  parts: number;
  sizeBytes: number;
  storedPath: string;
}

export interface ThreadArchiveAttachmentPart {
  data: Buffer;
  index: number;
  storedPath: string;
}

export interface ParsedThreadArchive {
  header: ThreadFileHeader;
  seekTable: ThreadFileSeekTable;
  tables: ThreadArchiveTableRow[];
  events: ThreadArchiveEvent[];
  retained: ThreadArchiveRetained[];
  attachments: ThreadArchiveAttachment[];
  attachmentParts: ThreadArchiveAttachmentPart[];
}

export interface ThreadMovePlan {
  newThreadId: string;
  targetProjectId: string;
  targetProjectName: string;
  sourceEnvironmentId: string | null;
  targetEnvironmentId: string | null;
  now: number;
}

export class ThreadArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ThreadArchiveError";
  }
}

const frameEntrySchema = z.object({
  compressedBytes: z.number().int().nonnegative(),
  firstSequence: z.number().int(),
  lastSequence: z.number().int(),
  offset: z.number().int().nonnegative(),
  rawBytes: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
  sha256: z.string().length(64),
});

const seekTableSchema = z.object({
  formatVersion: z.number().int(),
  frames: z.array(frameEntrySchema),
  headerBytes: z.number().int().positive(),
  lastSequence: z.number().int().nullable(),
  rawBytes: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
  threadId: z.string().min(1),
});

const headerLineSchema = z.object({
  kind: z.literal("header"),
  format: z.literal(THREAD_FILE_FORMAT),
  formatVersion: z.number().int(),
  archivedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  exportedAt: z.number().int(),
  projectId: z.string().min(1),
  projectName: z.string().nullable(),
  providerId: z.string().min(1),
  threadId: z.string().min(1),
  title: z.string().nullable(),
});

const eventLineBaseSchema = z.object({
  kind: z.literal("event"),
  createdAt: z.number().int(),
  environmentId: z.string().nullable(),
  id: z.string().min(1),
  itemId: z.string().nullable(),
  itemKind: z.string().nullable(),
  parentToolCallId: z.string().nullable(),
  providerThreadId: z.string().nullable(),
  scopeKind: z.string().min(1),
  sequence: z.number().int(),
  threadId: z.string().min(1),
  turnId: z.string().nullable(),
  type: z.string().min(1),
});

const eventLineSchema = z.union([
  eventLineBaseSchema.extend({ data: z.record(z.string(), z.unknown()) }),
  eventLineBaseSchema.extend({ dataText: z.string() }),
]);

const retainedLineSchema = z.object({
  kind: z.literal("retained"),
  eventId: z.string().min(1),
  expiresAt: z.number().int(),
  outputPath: z.string().min(1),
  value: z.string(),
});

const tableLineSchema = z.object({
  kind: z.literal("row"),
  table: z.enum(THREAD_FILE_TABLES),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
});

const attachmentLineSchema = z.object({
  kind: z.literal("attachment"),
  storedPath: z.string().min(1),
  originalName: z.string(),
  mimeType: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  parts: z.number().int().nonnegative(),
});

const attachmentPartLineSchema = z.object({
  kind: z.literal("attachmentPart"),
  storedPath: z.string().min(1),
  index: z.number().int().nonnegative(),
  data: z.string(),
});

/** Generate an ID in BB's own `<prefix>_[23456789abcdefghijkmnpqrstuvwxyz]{10}` grammar. */
function generateBbId(prefix: string): string {
  const bytes = randomBytes(GENERATED_ID_SUFFIX_LENGTH);
  let suffix = "";
  for (let i = 0; i < GENERATED_ID_SUFFIX_LENGTH; i += 1) {
    suffix += GENERATED_ID_ALPHABET[bytes[i]! % GENERATED_ID_ALPHABET.length];
  }
  return `${prefix}_${suffix}`;
}

export function generateBbThreadId(): string {
  return generateBbId("thr");
}

/** The event type BB reads to decide which thread owns a provider session. */
export const SESSION_IDENTITY_EVENT_TYPE = "thread/identity";

/** Replace whole string values inside a JSON document; free text is never touched. */
function replaceJsonStrings(
  text: string,
  replacements: ReadonlyMap<string, string>,
): string {
  let changed = false;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      const next = replacements.get(value);
      if (next === undefined) return value;
      changed = true;
      return next;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, visit(item)]),
      );
    }
    return value;
  };
  try {
    const next = visit(JSON.parse(text));
    return changed ? JSON.stringify(next) : text;
  } catch {
    return text;
  }
}

export function isValidBbThreadId(id: string): boolean {
  return /^thr_[23456789abcdefghijkmnpqrstuvwxyz]{10}$/.test(id);
}

function parseJsonWithSchema<T>(
  what: string,
  text: string,
  schema: z.ZodType<T>,
): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ThreadArchiveError(`Unreadable ${what} JSON`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ThreadArchiveError(`Invalid ${what} structure`);
  }
  return parsed.data;
}

/** Parse and checksum-verify a BB `.jsonl.zst` thread archive. */
export async function parseThreadArchive(
  input: Uint8Array,
): Promise<ParsedThreadArchive> {
  const buffer = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

  if (buffer.length < SEEK_TRAILER_BYTES) {
    throw new ThreadArchiveError("Thread archive is truncated");
  }
  const trailer = buffer.subarray(buffer.length - SEEK_TRAILER_BYTES);
  if (trailer.toString("ascii", 4) !== SEEK_TRAILER_MAGIC) {
    throw new ThreadArchiveError(
      "Buffer is not a valid bb.thread archive (missing BBHSEEK1 trailer)",
    );
  }

  const tableLength = trailer.readUInt32LE(0);
  if (tableLength > buffer.length - SEEK_TRAILER_BYTES) {
    throw new ThreadArchiveError("Thread archive seek table length is invalid");
  }

  const tableStart = buffer.length - SEEK_TRAILER_BYTES - tableLength;
  const tableBytes = buffer.subarray(tableStart, tableStart + tableLength);
  const seekTable = parseJsonWithSchema(
    "seek table",
    tableBytes.toString("utf8"),
    seekTableSchema,
  );
  if (seekTable.formatVersion !== THREAD_FILE_FORMAT_VERSION) {
    throw new ThreadArchiveError(
      `Unsupported thread archive format version ${seekTable.formatVersion}`,
    );
  }
  if (
    seekTable.headerBytes > tableStart ||
    seekTable.frames.some(
      (entry) =>
        entry.offset < seekTable.headerBytes ||
        entry.offset + entry.compressedBytes > tableStart,
    )
  ) {
    throw new ThreadArchiveError("Thread archive frame offsets are out of range");
  }

  const headerCompressed = buffer.subarray(0, seekTable.headerBytes);
  const headerRaw = await zstdDecompress(headerCompressed, {
    maxOutputLength: HEADER_MAX_RAW_BYTES,
  });
  const headerLine = headerRaw.toString("utf8").split("\n", 1)[0] ?? "";
  const {
    kind: _kind,
    format: _format,
    formatVersion,
    ...header
  } = parseJsonWithSchema("header", headerLine, headerLineSchema);

  if (formatVersion !== THREAD_FILE_FORMAT_VERSION) {
    throw new ThreadArchiveError(
      `Unsupported header format version ${formatVersion}`,
    );
  }
  if (header.threadId !== seekTable.threadId) {
    throw new ThreadArchiveError(
      "Header threadId does not match seek table threadId",
    );
  }

  const tables: ThreadArchiveTableRow[] = [];
  const events: ThreadArchiveEvent[] = [];
  const retained: ThreadArchiveRetained[] = [];
  const attachments: ThreadArchiveAttachment[] = [];
  const attachmentParts: ThreadArchiveAttachmentPart[] = [];

  for (const entry of seekTable.frames) {
    const compressed = buffer.subarray(
      entry.offset,
      entry.offset + entry.compressedBytes,
    );
    const actualSha = createHash("sha256").update(compressed).digest("hex");
    if (actualSha !== entry.sha256) {
      throw new ThreadArchiveError(
        `Frame at offset ${entry.offset} failed SHA-256 verification`,
      );
    }
    const raw = await zstdDecompress(compressed, {
      maxOutputLength: Math.max(1, entry.rawBytes),
    });
    if (raw.length !== entry.rawBytes) {
      throw new ThreadArchiveError(
        `Frame at offset ${entry.offset} decoded to ${raw.length} bytes, expected ${entry.rawBytes}`,
      );
    }

    let frameEventCount = 0;
    const lines = raw.toString("utf8").split("\n");
    for (const line of lines) {
      if (line.length === 0) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new ThreadArchiveError(
          `Invalid JSON line in frame at offset ${entry.offset}`,
        );
      }
      const kind =
        typeof parsed === "object" && parsed !== null && "kind" in parsed
          ? (parsed as { kind: unknown }).kind
          : undefined;

      switch (kind) {
        case "event": {
          const { kind: _k, ...cols } = eventLineSchema.parse(parsed);
          if (cols.threadId !== seekTable.threadId) {
            throw new ThreadArchiveError(
              "Archive contains an event belonging to a different thread",
            );
          }
          frameEventCount += 1;
          if ("dataText" in cols) {
            const { dataText, ...rest } = cols;
            events.push({ ...rest, data: dataText, dataAsObject: false });
          } else {
            const { data, ...rest } = cols;
            events.push({
              ...rest,
              data: JSON.stringify(data),
              dataAsObject: true,
            });
          }
          break;
        }
        case "retained": {
          const { kind: _k, ...output } = retainedLineSchema.parse(parsed);
          retained.push(output);
          break;
        }
        case "row": {
          const row = tableLineSchema.parse(parsed);
          const ownerId =
            row.table === "threads" ? row.values.id : row.values.thread_id;
          if (ownerId !== seekTable.threadId) {
            throw new ThreadArchiveError(
              `Archive table row in ${row.table} belongs to a different thread`,
            );
          }
          if (
            (row.table === "threads" || "project_id" in row.values) &&
            row.values.project_id !== header.projectId
          ) {
            throw new ThreadArchiveError(
              `Archive table row in ${row.table} has mismatched project_id`,
            );
          }
          tables.push({ table: row.table, values: row.values });
          break;
        }
        case "attachment": {
          const { kind: _k, ...att } = attachmentLineSchema.parse(parsed);
          attachments.push(att);
          break;
        }
        case "attachmentPart": {
          const part = attachmentPartLineSchema.parse(parsed);
          attachmentParts.push({
            storedPath: part.storedPath,
            index: part.index,
            data: Buffer.from(part.data, "base64"),
          });
          break;
        }
        default:
          throw new ThreadArchiveError(
            `Unknown line kind in frame at offset ${entry.offset}`,
          );
      }
    }

    if (frameEventCount !== entry.rows) {
      throw new ThreadArchiveError(
        `Frame at offset ${entry.offset} had ${frameEventCount} events, expected ${entry.rows}`,
      );
    }
  }

  return {
    header,
    seekTable,
    tables,
    events,
    retained,
    attachments,
    attachmentParts,
  };
}

/** Rewrite a parsed thread archive for import into a different project with fresh unique PKs. */
export function rewriteThreadArchive(
  source: ParsedThreadArchive,
  plan: ThreadMovePlan,
): {
  archive: ParsedThreadArchive;
  eventIdMap: ReadonlyMap<string, string>;
} {
  if (!isValidBbThreadId(plan.newThreadId)) {
    throw new ThreadArchiveError(
      `Invalid target thread ID "${plan.newThreadId}"`,
    );
  }

  const eventIdMap = new Map<string, string>();
  for (const event of source.events) {
    eventIdMap.set(event.id, generateBbId("evt"));
  }

  const sourceThreadId = source.header.threadId;
  const replacements = new Map([[sourceThreadId, plan.newThreadId]]);
  if (plan.sourceEnvironmentId !== null && plan.targetEnvironmentId !== null) {
    replacements.set(plan.sourceEnvironmentId, plan.targetEnvironmentId);
  }

  const header: ThreadFileHeader = {
    ...source.header,
    threadId: plan.newThreadId,
    projectId: plan.targetProjectId,
    projectName: plan.targetProjectName,
    exportedAt: plan.now,
  };

  const tables: ThreadArchiveTableRow[] = source.tables.map((row) => {
    const nextValues: Record<string, ThreadFileValue> = { ...row.values };

    if (row.table === "threads") {
      nextValues.id = plan.newThreadId;
      nextValues.project_id = plan.targetProjectId;
      nextValues.environment_id = plan.targetEnvironmentId;
      // The parent stays in the source project; keeping the link would nest the
      // moved thread there instead of listing it in its new project.
      nextValues.parent_thread_id = null;
      if (typeof nextValues.startup_context === "string") {
        nextValues.startup_context = replaceJsonStrings(
          nextValues.startup_context,
          replacements,
        );
      }
      return { table: row.table, values: nextValues };
    }

    nextValues.thread_id = plan.newThreadId;
    if ("project_id" in nextValues) {
      nextValues.project_id = plan.targetProjectId;
    }
    if (row.table === "prompt_history_entries") {
      nextValues.id = generateBbId("phist");
    } else if (row.table === "thread_search_segments") {
      // BB derives this ID and upserts on it, so a random one would make a
      // later rename violate the (thread, kind, key) unique index.
      nextValues.id = `${plan.newThreadId}:${String(nextValues.source_kind)}:${String(nextValues.source_key)}`;
    } else if (
      row.table === "thread_tabs" &&
      typeof nextValues.tabs_json === "string"
    ) {
      nextValues.tabs_json = replaceJsonStrings(
        nextValues.tabs_json,
        replacements,
      );
    }

    return { table: row.table, values: nextValues };
  });

  const events: ThreadArchiveEvent[] = source.events.map((event) => {
    const nextId = eventIdMap.get(event.id)!;
    const nextEnvId =
      event.environmentId !== null &&
      event.environmentId === plan.sourceEnvironmentId
        ? plan.targetEnvironmentId
        : event.environmentId;
    return {
      ...event,
      id: nextId,
      threadId: plan.newThreadId,
      environmentId: nextEnvId,
      // BB gives a provider session to the thread whose identity event is
      // oldest and refuses to resume it on a tie. One millisecond earlier hands
      // the session to the moved thread; the original can no longer resume it.
      createdAt:
        event.type === SESSION_IDENTITY_EVENT_TYPE
          ? event.createdAt - 1
          : event.createdAt,
    };
  });

  const retained: ThreadArchiveRetained[] = source.retained.map((item) => ({
    ...item,
    eventId: eventIdMap.get(item.eventId) ?? item.eventId,
  }));

  return {
    archive: {
      header,
      seekTable: {
        ...source.seekTable,
        threadId: plan.newThreadId,
      },
      tables,
      events,
      retained,
      attachments: source.attachments.map((att) => ({ ...att })),
      attachmentParts: source.attachmentParts.map((part) => ({
        ...part,
        data: Buffer.from(part.data),
      })),
    },
    eventIdMap,
  };
}

function serializeEventLine(event: ThreadArchiveEvent): string {
  const cols = {
    kind: "event",
    id: event.id,
    threadId: event.threadId,
    environmentId: event.environmentId,
    scopeKind: event.scopeKind,
    turnId: event.turnId,
    providerThreadId: event.providerThreadId,
    sequence: event.sequence,
    type: event.type,
    itemId: event.itemId,
    itemKind: event.itemKind,
    parentToolCallId: event.parentToolCallId,
    createdAt: event.createdAt,
  };
  if (event.dataAsObject) {
    try {
      const parsed = JSON.parse(event.data) as unknown;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        JSON.stringify(parsed) === event.data
      ) {
        return JSON.stringify({ ...cols, data: parsed });
      }
    } catch {
      // Fall back to dataText below.
    }
  }
  return JSON.stringify({ ...cols, dataText: event.data });
}

/** Serialize a thread archive into BB's `.jsonl.zst` format with seek table and checksums. */
export async function serializeThreadArchive(
  archive: ParsedThreadArchive,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let offset = 0;

  const headerLine = `${JSON.stringify({
    kind: "header",
    format: THREAD_FILE_FORMAT,
    formatVersion: THREAD_FILE_FORMAT_VERSION,
    ...archive.header,
  })}\n`;
  const headerFrame = await zstdCompress(Buffer.from(headerLine, "utf8"), {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
  });
  chunks.push(headerFrame);
  offset += headerFrame.length;
  const headerBytes = headerFrame.length;

  const frames: ThreadFileFrameEntry[] = [];
  let pendingLines: string[] = [];
  let pendingBytes = 0;
  let pendingRows = 0;
  let pendingFirst: number | null = null;
  let pendingLast: number | null = null;
  let totalRows = 0;
  let totalRawBytes = 0;
  let lastSequence: number | null = null;

  async function flushFrame(): Promise<void> {
    if (pendingLines.length === 0) return;
    const raw = Buffer.from(`${pendingLines.join("\n")}\n`, "utf8");
    const compressed = await zstdCompress(raw, {
      params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
    });
    const frameOffset = offset;
    chunks.push(compressed);
    offset += compressed.length;
    frames.push({
      compressedBytes: compressed.length,
      firstSequence: pendingFirst ?? 0,
      lastSequence: pendingLast ?? pendingFirst ?? 0,
      offset: frameOffset,
      rawBytes: raw.length,
      rows: pendingRows,
      sha256: createHash("sha256").update(compressed).digest("hex"),
    });
    totalRows += pendingRows;
    totalRawBytes += raw.length;
    pendingLines = [];
    pendingBytes = 0;
    pendingRows = 0;
    pendingFirst = null;
    pendingLast = null;
  }

  async function pushLine(line: string, eventSeq?: number): Promise<void> {
    pendingLines.push(line);
    pendingBytes += Buffer.byteLength(line, "utf8") + 1;
    if (eventSeq !== undefined) {
      pendingRows += 1;
      pendingFirst ??= eventSeq;
      pendingLast = eventSeq;
      lastSequence = eventSeq;
    }
    if (pendingBytes >= FRAME_TARGET_RAW_BYTES) {
      await flushFrame();
    }
  }

  for (const row of archive.tables) {
    await pushLine(
      JSON.stringify({ kind: "row", table: row.table, values: row.values }),
    );
  }

  const retainedByEvent = new Map<string, ThreadArchiveRetained[]>();
  for (const item of archive.retained) {
    const list = retainedByEvent.get(item.eventId) ?? [];
    list.push(item);
    retainedByEvent.set(item.eventId, list);
  }

  for (const event of archive.events) {
    await pushLine(serializeEventLine(event), event.sequence);
    const outputs = retainedByEvent.get(event.id);
    if (outputs) {
      for (const out of outputs) {
        await pushLine(
          JSON.stringify({
            kind: "retained",
            eventId: out.eventId,
            outputPath: out.outputPath,
            value: out.value,
            expiresAt: out.expiresAt,
          }),
        );
      }
    }
  }

  const partsByPath = new Map<string, ThreadArchiveAttachmentPart[]>();
  for (const part of archive.attachmentParts) {
    const list = partsByPath.get(part.storedPath) ?? [];
    list.push(part);
    partsByPath.set(part.storedPath, list);
  }
  for (const att of archive.attachments) {
    await pushLine(
      JSON.stringify({
        kind: "attachment",
        storedPath: att.storedPath,
        originalName: att.originalName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        parts: att.parts,
      }),
    );
    const parts = (partsByPath.get(att.storedPath) ?? []).sort(
      (a, b) => a.index - b.index,
    );
    for (const part of parts) {
      await pushLine(
        JSON.stringify({
          kind: "attachmentPart",
          storedPath: part.storedPath,
          index: part.index,
          data: part.data.toString("base64"),
        }),
      );
    }
  }

  await flushFrame();

  const seekTable: ThreadFileSeekTable = {
    formatVersion: THREAD_FILE_FORMAT_VERSION,
    frames,
    headerBytes,
    lastSequence,
    rawBytes: totalRawBytes,
    rows: totalRows,
    threadId: archive.header.threadId,
  };
  const tableBytes = Buffer.from(JSON.stringify(seekTable), "utf8");
  const trailer = Buffer.alloc(SEEK_TRAILER_BYTES);
  trailer.writeUInt32LE(tableBytes.length, 0);
  trailer.write(SEEK_TRAILER_MAGIC, 4, "ascii");
  const payload = Buffer.concat([tableBytes, trailer]);
  const skippableHeader = Buffer.alloc(8);
  skippableHeader.writeUInt32LE(SKIPPABLE_FRAME_MAGIC, 0);
  skippableHeader.writeUInt32LE(payload.length, 4);
  chunks.push(skippableHeader, payload);

  return new Uint8Array(Buffer.concat(chunks));
}
