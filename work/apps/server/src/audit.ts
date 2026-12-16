import { serverEnvironment, withServerFiles } from "./server-file-scope.js";
import { dirname, join } from "node:path";
import { appendFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { mobileworkRoot } from "@openwork/mobilework-paths";
import type { AuditEntry } from "./types.js";
import { ensureDir, exists } from "./utils.js";
import { resolveWorkspaceAuditLogPath } from "./workspace-runtime-dir.js";

function expandHome(value: string): string {
  if (value.startsWith("~/")) {
    return join(homedir(), value.slice(2));
  }
  return value;
}

function resolveHome(env: NodeJS.ProcessEnv = serverEnvironment()): string {
  return String(env.HOME ?? env.USERPROFILE ?? "").trim() || homedir();
}

function resolveOpenworkDataDir(): string {
  const override = serverEnvironment().MOBILEWORK_DATA_DIR?.trim();
  if (override) return expandHome(override);
  // MobileWork: data lives under the branded home (`mobileworkRoot()`/server),
  // not the legacy ~/.openwork/openwork-server. Override still wins.
  // UAT injects MOBILEWORK_DIR_NAME=cmcc/.mobilework_uat so this follows identity.
  return join(mobileworkRoot(resolveHome(serverEnvironment()), serverEnvironment()), "server");
}

export function auditLogPath(workspaceId: string): string {
  return join(resolveOpenworkDataDir(), "audit", `${workspaceId}.jsonl`);
}

export function workspaceAuditLogPath(workspaceRoot: string): string {
  return resolveWorkspaceAuditLogPath(workspaceRoot);
}

async function resolveReadableAuditPath(workspaceRoot: string, workspaceId: string): Promise<string | null> {
  const primary = auditLogPath(workspaceId);
  if (await exists(primary)) return primary;
  const workspaceLocal = workspaceAuditLogPath(workspaceRoot);
  if (await exists(workspaceLocal)) return workspaceLocal;
  return null;
}

export async function recordAudit(workspaceRoot: string, entry: AuditEntry): Promise<void> {
  return withServerFiles(async () => {
  const workspaceId = entry.workspaceId?.trim();
  if (!workspaceId) {
    const path = workspaceAuditLogPath(workspaceRoot);
    await ensureDir(dirname(path));
    await appendFile(path, JSON.stringify(entry) + "\n", "utf8");
    return;
  }

  const path = auditLogPath(workspaceId);
  await ensureDir(dirname(path));
  await appendFile(path, JSON.stringify(entry) + "\n", "utf8");
  });
}

export async function readLastAudit(workspaceRoot: string, workspaceId: string): Promise<AuditEntry | null> {
  const path = await resolveReadableAuditPath(workspaceRoot, workspaceId);
  if (!path) return null;
  const content = await readFile(path, "utf8");
  const lines = content.trim().split("\n");
  const last = lines[lines.length - 1];
  if (!last) return null;
  try {
    return JSON.parse(last) as AuditEntry;
  } catch {
    return null;
  }
}
