import { resolve, normalize, sep } from "node:path";

const BLOCKED_ROOTS = [
  "/etc", "/bin", "/sbin", "/usr/bin", "/System", "/Library",
  "C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)",
];

function isBlockedRoot(resolvedPath) {
  const lower = resolve(resolvedPath).toLowerCase();
  for (const root of BLOCKED_ROOTS) {
    const rootLower = root.toLowerCase();
    if (lower === rootLower || lower.startsWith(`${rootLower}${sep}`)) return true;
  }
  return false;
}

export function resolveSafeWorkspaceArg(raw, label = "workspace_dir") {
  if (!raw || typeof raw !== "string") throw new Error(`用法：缺少 ${label}`);
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0")) throw new Error(`路径非法：${label} 无效`);
  if (/(^|[/\\])\.\.([/\\]|$)/.test(trimmed)) {
    throw new Error(`路径非法：${label} 不能包含 ..`);
  }
  const workspace = resolve(trimmed);
  const normalized = normalize(workspace);
  if (isBlockedRoot(normalized)) {
    throw new Error(`路径非法：${label} 不能指向系统目录`);
  }
  return workspace;
}
