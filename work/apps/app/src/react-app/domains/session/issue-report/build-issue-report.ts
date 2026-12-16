/**
 * 问题报告（离线诊断包）构建器。
 *
 * 把一段真实会话打成可离线发送的诊断 ZIP：同时采集引擎**真相源**
 * (`sync.history` 原始事件) 与用户**视角投影** (`session.messages`)，加运行环境
 * 元信息，脱敏后打包。仅产出文件——不自动外发（见方案 `apps/app/pr/issue-report/`）。
 */

import type { createClient } from "@/app/lib/opencode";

import { pullSessionTree, type RawSessionMessages } from "../bundle/pull-messages";
import { redact } from "../bundle/redact";
import { zipBundle, type ZipEntry } from "../bundle/zip-bundle";

type OpencodeClient = ReturnType<typeof createClient>;

/** A single persisted sync event, as returned by `sync.history`. */
interface SyncHistoryEvent {
  id: string;
  aggregate_id: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
}

/** Build-time inputs the caller assembles (versions/runtime come from the shell). */
export interface IssueReportInput {
  client: OpencodeClient;
  workspaceId: string;
  sessionId: string;
  /** 用户填写：遇到的现象 / 期望行为（必填）。 */
  description: string;
  /** 可选：复现步骤。 */
  reproSteps?: string;
  meta: { appVersion: string; hostRuntime?: string };
  signal?: AbortSignal;
  onProgress?: (progress: { sessions: number; messages: number }) => void;
}

export interface IssueReportManifest {
  schema: "mobilework-issue-report/v1";
  createdAt: string;
  sessionId: string;
  workspaceId: string;
  /** All session ids included (root + subagent tree). */
  sessions: string[];
  counts: { sessions: number; messages: number; events: number };
  /** Whether `sync.history` (真相源) was reachable. */
  syncHistory: "ok" | "unavailable";
  redaction: { applied: true; note: string };
  app: { version: string; hostRuntime?: string };
}

export interface IssueReportResult {
  blob: Blob;
  fileName: string;
  manifest: IssueReportManifest;
}

/** Pull the project's sync history, filtered to the session tree's aggregates. */
async function collectSyncHistory(
  client: OpencodeClient,
  sessionIds: Set<string>,
): Promise<{ status: "ok" | "unavailable"; events: SyncHistoryEvent[] }> {
  try {
    // Empty body ⇒ every aggregate returns its full history; filter to ours.
    const result = await client.sync.history.list({ body: {} });
    const all = (result.data ?? []) as SyncHistoryEvent[];
    const events = all
      .filter((event) => sessionIds.has(event.aggregate_id))
      .sort((a, b) => (a.aggregate_id === b.aggregate_id ? a.seq - b.seq : a.aggregate_id.localeCompare(b.aggregate_id)));
    return { status: "ok", events };
  } catch {
    // sync loop may not be running (sync.start) — degrade gracefully.
    return { status: "unavailable", events: [] };
  }
}

function runtimeEnv(meta: IssueReportInput["meta"]) {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return {
    app: meta.appVersion,
    hostRuntime: meta.hostRuntime ?? "unknown",
    userAgent: nav?.userAgent ?? "unknown",
    platform: nav?.platform ?? "unknown",
    language: nav?.language ?? "unknown",
    capturedAt: new Date().toISOString(),
  };
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);

/** Assemble the diagnostic bundle. Returns the ZIP blob + suggested file name. */
export async function buildIssueReport(input: IssueReportInput): Promise<IssueReportResult> {
  const tree: RawSessionMessages[] = await pullSessionTree(input.client, input.sessionId, {
    signal: input.signal,
    onProgress: input.onProgress,
  });
  const sessionIds = new Set(tree.map((entry) => entry.sessionId));
  const history = await collectSyncHistory(input.client, sessionIds);

  const createdAt = new Date().toISOString();
  const messageCount = tree.reduce((sum, entry) => sum + entry.messages.length, 0);

  const manifest: IssueReportManifest = {
    schema: "mobilework-issue-report/v1",
    createdAt,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    sessions: tree.map((entry) => entry.sessionId),
    counts: { sessions: tree.length, messages: messageCount, events: history.events.length },
    syncHistory: history.status,
    redaction: { applied: true, note: "全部 JSON/文本已按敏感 key 统一脱敏" },
    app: { version: input.meta.appVersion, hostRuntime: input.meta.hostRuntime },
  };

  const report = {
    description: input.description,
    reproSteps: input.reproSteps ?? "",
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    createdAt,
  };

  const historyDocument = history.status === "ok"
    ? { status: "ok", events: history.events }
    : { status: "unavailable", reason: "sync.history 不可达（sync loop 可能未启动）" };
  const safeManifest = redact(manifest);
  const documents = [
    { path: "report.json", value: redact(report) },
    { path: "manifest.json", value: safeManifest },
    { path: "sync-history.json", value: redact(historyDocument) },
    { path: "env.json", value: redact(runtimeEnv(input.meta)) },
    ...tree.map((entry) => ({
      path: `messages/${entry.sessionId}.json`,
      value: redact(entry.messages),
    })),
  ];
  const entries: ZipEntry[] = documents.map((entry) => ({
    path: entry.path,
    data: pretty(entry.value),
  }));

  const blob = await zipBundle(entries);
  const stamp = createdAt.replace(/[:.]/g, "-");
  const fileName = `issue-report-${input.sessionId}-${stamp}.zip`.replace(/[<>:"/\\|?*]/g, "_");
  return { blob, fileName, manifest: safeManifest };
}
