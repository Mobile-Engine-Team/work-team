/**
 * 工具调用事实 → 权限留痕（会话流提示条与审计）。
 *
 * 为什么需要这一层：Windows/Linux 上 `edit` 由引擎委派沙箱（`permission/next.ts:279`），
 * 客户端收不到权限请求；技能调用根本不在权限通道里。这两类的 L0/L1 留痕只能从
 * **工具调用事实**（`message.part.updated` 的 completed 帧）派生。
 *
 * 幂等：同一次调用已有决策记录时不再重复写（macOS 上 edit 走权限通道，已经记过）。
 * 只记录 L0/L1：L2/L3 的呈现归确认卡/沙箱面板，不在会话流重复。
 */
import type { PendingPermission } from "@/app/types";
import { classifySkillObservation } from "./permission-decision";
import { classifyPendingPermission } from "./permission-decision-context";
import {
  findPermissionDecisionByCall,
  notePermissionDecisionOutcome,
  recordPermissionDecision,
} from "./permission-decision-log";
import {
  aiWrittenPathsFromToolCall,
  noteAiWrittenFiles,
  noteOutsideRead,
  noteSkillUsage,
  noteToolInput,
} from "./permission-observation";
import { getSessionPermissionMode } from "./permission-policy";
import { resolvePermissionWorkspaceRoot } from "./permission-workspace-root";
import { classifyPathLocation } from "./workspace-path-boundary";

type ToolPartShape = {
  type?: unknown;
  sessionID?: unknown;
  callID?: unknown;
  tool?: unknown;
  state?: { status?: unknown; input?: unknown; metadata?: unknown };
};

/** 读取类工具（读外部目录要按 L1 首次轻提示）。 */
const READ_TOOLS = new Set(["read", "ls", "list", "glob", "grep"]);

/** 从读取类工具入参里取目标路径。 */
function readTargetsOf(input: unknown): string[] {
  if (!isRecord(input)) return [];
  const paths: string[] = [];
  // 只认路径字段：`glob`/`grep` 的 `pattern` 是匹配式（正则或通配），当路径判会
  // 得出错误的「读外部目录」。搜索根在 `path`，缺省是工作区。
  for (const key of ["filePath", "filepath", "path"]) {
    if (typeof input[key] === "string" && input[key].trim()) paths.push(input[key].trim());
  }
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) {
      if (typeof item === "string" && item.trim()) paths.push(item.trim());
    }
  }
  return paths;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function skillNameOf(input: unknown): string {
  if (!isRecord(input)) return "";
  if (typeof input.name === "string" && input.name.trim()) return input.name.trim();
  if (typeof input.skill === "string" && input.skill.trim()) return input.skill.trim();
  return "";
}

/**
 * 工具入参登记（每条 part 更新都调用）：权限请求只带 `patterns`，完整命令与差异要
 * 从工具事实里取。幂等，后到覆盖先到。
 */
export function observeToolPartInput(workspaceId: string, part: unknown): void {
  const record = part as ToolPartShape;
  if (record?.type !== "tool") return;
  if (typeof record.callID !== "string" || !record.callID) return;
  const input = record.state?.input;
  if (input === undefined || input === null) return;
  noteToolInput(workspaceId, record.callID, input);
}

/** 观测一条工具调用（幂等，失败静默：留痕不能影响消息流）。 */
export function observeToolPartForPermissions(workspaceId: string, part: unknown): void {
  const record = part as ToolPartShape;
  if (record?.type !== "tool") return;
  if (typeof record.sessionID !== "string" || !record.sessionID) return;
  if (typeof record.callID !== "string" || !record.callID) return;
  if (typeof record.tool !== "string" || !record.tool) return;
  if (record.state?.status !== "completed") return;
  const sessionId = record.sessionID;
  const callId = record.callID;
  const input = record.state.input;

  // 命令行执行结果：补齐「结果」字段（权限决策在放行时已记录）。
  if (record.tool === "bash" || record.tool === "shell") {
    const exit = isRecord(record.state.metadata) ? record.state.metadata.exit : undefined;
    if (typeof exit === "number") {
      notePermissionDecisionOutcome(workspaceId, callId, exit === 0 ? "ok" : "error");
    }
    return;
  }

  if (record.tool === "skill") {
    const name = skillNameOf(input);
    if (!name) return;
    const firstUse = noteSkillUsage(sessionId, name);
    if (findPermissionDecisionByCall(workspaceId, callId)) {
      notePermissionDecisionOutcome(workspaceId, callId, "ok");
      return;
    }
    recordPermissionDecision({
      workspaceId,
      sessionId,
      callId,
      permission: "skill",
      decision: classifySkillObservation({ name, firstUse }),
      disposition: "auto",
      autoReason: "level",
      mode: getSessionPermissionMode(workspaceId, sessionId),
      // 首次使用给 L1 提示；重复使用只写 L0 审计，不再刷会话流。
      noticeSuppressed: !firstUse,
    });
    notePermissionDecisionOutcome(workspaceId, callId, "ok");
    return;
  }

  if (READ_TOOLS.has(record.tool)) {
    const targets = readTargetsOf(input);
    if (targets.length === 0) return;
    if (findPermissionDecisionByCall(workspaceId, callId)) {
      notePermissionDecisionOutcome(workspaceId, callId, "ok");
      return;
    }
    const workspaceRoot = resolvePermissionWorkspaceRoot(workspaceId, sessionId);
    const outside = targets.find(
      (target) => classifyPathLocation(target, workspaceRoot) !== "workspace",
    );
    const target = outside ?? targets[0]!;
    const decision = classifyPendingPermission(
      workspaceId,
      sessionId,
      {
        id: callId,
        sessionID: sessionId,
        permission: "read",
        patterns: [target],
        metadata: {},
        always: [],
        receivedAt: Date.now(),
      },
      { workspaceRoot },
    );
    // 凭据读取是 L3，应由权限/沙箱通道处理；这里只补 L0/L1 留痕，不能把一条事后
    // 事实记成「L3 被自动放行」。
    if (decision.level === "L3") return;
    // 每次读取都写审计；「读外部目录」只有本会话第一次给轻提示，后续只审计。
    const firstOutsideRead = decision.level !== "L1" || noteOutsideRead(sessionId);
    recordPermissionDecision({
      workspaceId,
      sessionId,
      callId,
      permission: "read",
      decision,
      disposition: "auto",
      autoReason: "level",
      mode: getSessionPermissionMode(workspaceId, sessionId),
      noticeSuppressed: !firstOutsideRead,
    });
    notePermissionDecisionOutcome(workspaceId, callId, "ok");
    return;
  }

  const paths = aiWrittenPathsFromToolCall(record.tool, input);
  if (paths.length === 0) return;
  noteAiWrittenFiles(sessionId, paths);
  if (findPermissionDecisionByCall(workspaceId, callId)) {
    notePermissionDecisionOutcome(workspaceId, callId, "ok");
    return;
  }
  const metadata: Record<string, unknown> = isRecord(input) ? { ...input } : {};
  // 完成态的工具元数据里有引擎算好的 diff（edit/multi_edit）、filediff（write），
  // 卡片与 L1 提示条据此展示变更文件数、增删行数与关键片段。
  if (isRecord(record.state.metadata)) {
    if (typeof record.state.metadata.diff === "string" && record.state.metadata.diff) {
      metadata.diff = record.state.metadata.diff;
    }
    if (isRecord(record.state.metadata.filediff)) {
      metadata.filediff = record.state.metadata.filediff;
    }
  }
  // 记录仍用工具自己的权限名（write 与 edit 是引擎里两个独立权限），判定口径相同。
  const permissionName = record.tool === "write" ? "write" : "edit";
  const synthetic: PendingPermission = {
    id: callId,
    sessionID: sessionId,
    permission: permissionName,
    patterns: paths,
    metadata,
    always: [],
    receivedAt: Date.now(),
  };
  const decision = classifyPendingPermission(workspaceId, sessionId, synthetic);
  if (decision.level !== "L0" && decision.level !== "L1") return;
  recordPermissionDecision({
    workspaceId,
    sessionId,
    callId,
    permission: permissionName,
    decision,
    disposition: "auto",
    autoReason: "level",
    mode: getSessionPermissionMode(workspaceId, sessionId),
  });
  notePermissionDecisionOutcome(workspaceId, callId, "ok");
}
