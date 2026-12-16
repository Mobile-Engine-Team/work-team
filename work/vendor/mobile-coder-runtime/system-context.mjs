import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { directoryComparisonKey } from "../../packages/mobilework-paths/directory-identity.mjs";

export const repo = fileURLToPath(new URL("../../", import.meta.url));
export const evidence = process.env.MC_SYSTEM_EVIDENCE_ROOT ?? resolve(repo, "outputs/mc-sdk-system-test");

export async function desktopConnection() {
  const data = resolve(process.env.MC_SDK_DATA_ROOT ?? resolve(repo, "outputs/mc-sdk-desktop"));
  const state = JSON.parse(await readFile(resolve(data, "electron/openwork-server-state.json"), "utf8"));
  const tokens = JSON.parse(await readFile(resolve(data, "electron/openwork-server-tokens.json"), "utf8"));
  const workspace = resolve(process.env.MC_SDK_WORKSPACE_ROOT ?? resolve(data, "workspace"));
  const registry = JSON.parse(await readFile(resolve(data, "home/.mobilework/config/server.json"), "utf8"));
  const activeWorkspace = registry.workspaces[0];
  assert(activeWorkspace && directoryComparisonKey(activeWorkspace.path).startsWith(directoryComparisonKey(data) + "/"), "当前服务端工作区不在测试数据根内");
  const key = Object.keys(state.workspacePorts).find(path => directoryComparisonKey(path) === directoryComparisonKey(activeWorkspace.path));
  assert(key, "验证工作区没有服务端记录");
  const token = tokens.workspaces[key]?.ownerToken;
  assert(token, "验证工作区没有凭据");
  const server = `http://127.0.0.1:${state.workspacePorts[key]}`;
  const headers = { Authorization: `Bearer ${token}` };
  return { workspace: activeWorkspace.path, key, data, server, headers, workspaceId: activeWorkspace.id, engine: `${server}/workspace/${activeWorkspace.id}/opencode` };
}

export async function saveResult(name, value) {
  await mkdir(evidence, { recursive: true });
  await writeFile(resolve(evidence, name), JSON.stringify(value, null, 2));
}

export async function request(url, headers, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...headers, ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers }, signal: options.signal ?? AbortSignal.timeout(45_000) });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}
