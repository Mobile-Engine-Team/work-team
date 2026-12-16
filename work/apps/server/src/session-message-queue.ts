// Recorder legacy receipt migration only. No user queue dispatcher or HTTP API.
import { ApiError } from "./errors.js";
export type QueueSqlValue = string | number | null;
export type QueueDb = {
  exec(sql: string): void;
  get(sql: string, params?: QueueSqlValue[]): unknown;
  all(sql: string, params?: QueueSqlValue[]): unknown[];
  run(sql: string, params?: QueueSqlValue[]): { changes: number };
  close(): void;
};

// Private legacy SQLite row shape.
export type SessionQueueState =
  | "pending" | "claimed" | "sending" | "accepted" | "cancelled" | "failed" | "uncertain";

export type SessionQueueItem = {
  id: string;
  workspaceId: string;
  sessionId: string;
  kind: "user" | "recording";
  clientId?: string;
  clientEpoch?: string;
  draftId?: string;
  recordingId?: string;
  messageId: string;
  partId?: string;
  text?: string;
  state: SessionQueueState;
  position: number;
  version: number;
  createdAt: number;
  acceptedAt?: number;
  claimedBy?: string;
  error?: string;
};

export type QueueDispatchInput = {
  workspaceId: string;
  sessionId: string;
  messageID: string;
  parts: unknown[];
  agent?: string;
  context: Record<string, unknown>;
  operation?: "command" | "shell";
};
export type QueueDispatchResult = { accepted: boolean; blocked?: string; uncertain?: boolean; error?: string };
const ACTIVE_SQL = "kind = 'user' AND state NOT IN ('accepted', 'cancelled')";
const COLUMNS = `message_id AS id, workspace_id AS workspaceId, session_id AS sessionId,
  kind, client_id AS clientId, client_epoch AS clientEpoch, draft_id AS draftId,
  recording_id AS recordingId, message_id AS messageId, part_id AS partId, text,
  state, position, version, created_at AS createdAt, accepted_at AS acceptedAt, claimed_by AS claimedBy, error`;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function state(value: unknown): value is SessionQueueState {
  return value === "pending" || value === "claimed" || value === "sending" || value === "accepted"
    || value === "cancelled" || value === "failed" || value === "uncertain";
}
function parseItem(value: unknown): SessionQueueItem | undefined {
  if (value === undefined || value === null) return undefined;
  if (!record(value) || typeof value.id !== "string" || typeof value.workspaceId !== "string"
    || typeof value.sessionId !== "string" || (value.kind !== "user" && value.kind !== "recording")
    || typeof value.messageId !== "string" || !state(value.state) || typeof value.position !== "number"
    || typeof value.version !== "number" || typeof value.createdAt !== "number") {
    throw new Error("Invalid session message queue row");
  }
  return {
    id: value.id, workspaceId: value.workspaceId, sessionId: value.sessionId,
    kind: value.kind, messageId: value.messageId, state: value.state,
    position: value.position, version: value.version, createdAt: value.createdAt,
    ...(typeof value.clientId === "string" ? { clientId: value.clientId } : {}),
    ...(typeof value.clientEpoch === "string" ? { clientEpoch: value.clientEpoch } : {}),
    ...(typeof value.draftId === "string" ? { draftId: value.draftId } : {}),
    ...(typeof value.recordingId === "string" ? { recordingId: value.recordingId } : {}),
    ...(typeof value.partId === "string" ? { partId: value.partId } : {}),
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...(typeof value.acceptedAt === "number" ? { acceptedAt: value.acceptedAt } : {}),
    ...(typeof value.claimedBy === "string" ? { claimedBy: value.claimedBy } : {}),
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
}

export function queueItemFromDb(db: QueueDb, messageId: string): SessionQueueItem | undefined {
  return parseItem(db.get(`SELECT ${COLUMNS} FROM session_message_queue WHERE message_id = ?`, [messageId]));
}

export function initializeSessionQueueSchema(db: QueueDb): void {
  db.exec(`CREATE TABLE IF NOT EXISTS session_message_queue (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL, session_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('user', 'recording')),
    client_id TEXT, client_epoch TEXT, draft_id TEXT, recording_id TEXT,
    part_id TEXT, text TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending','claimed','sending','accepted','cancelled','failed','uncertain')),
    position INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, accepted_at INTEGER, error TEXT,
    claim_token TEXT, claimed_by TEXT, artifact_guard INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS session_message_queue_head
    ON session_message_queue(workspace_id, session_id, position);
  CREATE INDEX IF NOT EXISTS session_message_queue_recording ON session_message_queue(recording_id);
  CREATE TABLE IF NOT EXISTS session_message_queue_clients (
    workspace_id TEXT NOT NULL, client_id TEXT NOT NULL, client_epoch TEXT NOT NULL,
    PRIMARY KEY (workspace_id, client_id)
  );`);
  if (!db.all("PRAGMA table_info(session_message_queue)").some((column) => record(column) && column.name === "artifact_guard")) {
    db.exec("ALTER TABLE session_message_queue ADD COLUMN artifact_guard INTEGER NOT NULL DEFAULT 0");
  }
}

function scopedItem(db: QueueDb, workspaceId: string, id: string): SessionQueueItem {
  const item = queueItemFromDb(db, id);
  if (!item || item.workspaceId !== workspaceId) throw new ApiError(404, "queue_item_not_found", "Queued message not found");
  return item;
}
export class SessionMessageQueue {
  constructor(private readonly options: { openDb(): Promise<QueueDb> }) {}
  async list(workspaceId: string, sessionId?: string): Promise<SessionQueueItem[]> {
    const db = await this.options.openDb();
    try {
      return db.all(`SELECT ${COLUMNS} FROM session_message_queue
        WHERE workspace_id = ? AND ${ACTIVE_SQL}${sessionId ? " AND session_id = ?" : ""}
        ORDER BY position`, sessionId ? [workspaceId, sessionId] : [workspaceId]).map((row) => {
        const item = parseItem(row);
        if (!item) throw new Error("Missing queue row");
        return item;
      });
    } finally { db.close(); }
  }
  async get(workspaceId: string, id: string): Promise<SessionQueueItem> {
    const db = await this.options.openDb();
    try { return scopedItem(db, workspaceId, id); }
    finally { db.close(); }
  }
}
