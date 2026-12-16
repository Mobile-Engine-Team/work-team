import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
/**
 * 权限判定的观测数据：本会话内 AI 写过哪些文件、用过哪些技能。
 *
 * 这两份数据都是**派生事实**，不落盘、不持久化：
 * - `aiWrittenFiles` 供 R-03 判定「AI 生成并执行的脚本」= L1；数据来自工具调用事实
 *   （edit/multi_edit/write 的 filePath），不是额外索引。
 * - `usedSkills` 供「技能首次使用 L1」提示；键为 `技能名@版本`（版本取不到用
 *   `unknown`），升级版本后自然变成首次。
 *
 * 判据只用于「不弹窗档里给不给提示条」，不参与红线判定 —— 观测数据晚到/丢失时，
 * 脚本按 L2 保守处理，不会把高危放过去。
 */

const aiWrittenFiles = new Map<string, Set<string>>();
const usedSkills = new Map<string, Set<string>>();
const outsideReadNotified = new Set<string>();

/**
 * 工具入参缓存：引擎的 bash 权限请求把命令放在 `patterns` 里、`metadata` 为空，只有
 * 工具事实保留完整命令（管道、重定向等运算符）。键用工作区 + callID（callID 跨会话唯一）。
 */
const toolInputs = new Map<string, unknown>();
/** 入参缓存上限：按插入顺序淘汰，避免长会话无限增长。 */
const TOOL_INPUT_LIMIT = 2_000;

function toolInputKey(workspaceId: string, callId: string): string {
  return `${workspaceId}::${callId}`;
}

/** 记录一条工具调用的原始入参（每次 part 更新都可调用，后到覆盖先到）。 */
export function noteToolInput(workspaceId: string, callId: string, input: unknown): void {
  if (!workspaceId || !callId || input === undefined || input === null) return;
  const key = toolInputKey(workspaceId, callId);
  if (toolInputs.get(key) === input) return;
  toolInputs.delete(key);
  toolInputs.set(key, input);
  if (toolInputs.size > TOOL_INPUT_LIMIT) {
    const oldest = toolInputs.keys().next().value;
    if (typeof oldest === "string") toolInputs.delete(oldest);
  }
  notifyHitlPresentation();
}

export function getToolInput(workspaceId: string, callId: string | undefined): unknown {
  if (!workspaceId || !callId) return undefined;
  return toolInputs.get(toolInputKey(workspaceId, callId));
}

function addAll(target: Set<string>, values: Iterable<string>): void {
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed) target.add(trimmed);
  }
}

/** 记录 AI 写入的文件（edit/multi_edit/write 的入参路径）。 */
export function noteAiWrittenFiles(sessionId: string, paths: Iterable<string>): void {
  if (!sessionId) return;
  const current = aiWrittenFiles.get(sessionId) ?? new Set<string>();
  const size = current.size;
  addAll(current, paths);
  aiWrittenFiles.set(sessionId, current);
  if (current.size !== size) notifyHitlPresentation();
}

export function getAiWrittenFiles(sessionId: string): ReadonlySet<string> {
  return aiWrittenFiles.get(sessionId) ?? new Set();
}

/**
 * 记录技能使用；返回是否为「首次使用该技能+版本」（供 L1 提示条）。
 */
export function noteSkillUsage(sessionId: string, name: string, version?: string): boolean {
  if (!sessionId || !name.trim()) return false;
  const usageKey = `${name.trim()}@${(version ?? "").trim() || "unknown"}`;
  const current = usedSkills.get(sessionId) ?? new Set<string>();
  const first = !current.has(usageKey);
  current.add(usageKey);
  usedSkills.set(sessionId, current);
  return first;
}

/**
 * 外部读取是否已经提示过（SRS 4.1.9 / 4.1.12：读外部目录 L1，**首次**轻提示）。
 * 每个会话只提示一次，避免连续读文件把会话流刷满。
 */
export function noteOutsideRead(sessionId: string): boolean {
  if (!sessionId) return false;
  if (outsideReadNotified.has(sessionId)) return false;
  outsideReadNotified.add(sessionId);
  return true;
}

/** 从工具调用事实里提取 AI 写过的文件路径（只认写文件的工具）。 */
export function aiWrittenPathsFromToolCall(tool: string, input: unknown): string[] {
  if (tool !== "edit" && tool !== "multi_edit" && tool !== "write") return [];
  if (typeof input !== "object" || input === null) return [];
  const record = input as Record<string, unknown>;
  const paths: string[] = [];
  if (typeof record.filePath === "string") paths.push(record.filePath);
  if (typeof record.filepath === "string") paths.push(record.filepath);
  if (Array.isArray(record.files)) {
    for (const item of record.files) {
      if (typeof item === "string") paths.push(item);
      else if (typeof item === "object" && item !== null) {
        const entry = item as Record<string, unknown>;
        if (typeof entry.filePath === "string") paths.push(entry.filePath);
        if (typeof entry.relativePath === "string") paths.push(entry.relativePath);
      }
    }
  }
  return paths;
}

/** 会话删除时清掉该会话的派生事实（其余会话不受影响）。 */
export function clearPermissionObservationForSession(sessionId: string): void {
  if (!sessionId) return;
  const removed = aiWrittenFiles.delete(sessionId);
  usedSkills.delete(sessionId);
  outsideReadNotified.delete(sessionId);
  if (removed) notifyHitlPresentation();
}

/** 测试专用：清空观测状态。 */
export function __resetPermissionObservationForTest(): void {
  aiWrittenFiles.clear();
  usedSkills.clear();
  outsideReadNotified.clear();
  toolInputs.clear();
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  aiWrittenFiles.clear();
  usedSkills.clear();
  outsideReadNotified.clear();
  toolInputs.clear();
  notifyHitlPresentation();
});
