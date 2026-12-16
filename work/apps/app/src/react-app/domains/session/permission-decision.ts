/**
 * 权限判定层（SRS v1.1 4.1.3 / 4.1.4 / 4.1.9–4.1.13）。
 *
 * 输入一条权限请求（或一条工具调用事实），输出唯一等级 L0–L3、影响文案、可恢复性
 * 与会话授权用的类别键。判定只依赖本地规则表与拿得到的上下文（工作区根、AI 写入
 * 过的文件、技能版本），**不联网、不调模型**。
 *
 * 与旧实现的区别：
 * - 不再只有 shell 一条判定路径：edit / write / read / 会话内操作都有等级；
 * - `low` 拆成 L0（只读）与 L1（空间内可还原的改动）；
 * - 新增批量（>20 文件）与脚本溯源（AI 生成 → L1）；
 * - 失败方向不变：认不出、拿不准一律 L3。
 *
 * 引擎在 Windows/Linux 上把 read/edit/write 委派给沙箱（`permission/next.ts:279`），
 * 这些请求不会到客户端；沙箱侧的等级呈现由沙箱审批面板负责（见方案 D7）。
 */

import type { PendingPermission } from "@/app/types";
import {
  permissionCategoryKey,
  permissionLevelRank,
  type PermissionLevel,
} from "@openwork/types/permission-levels";
import { t } from "@/i18n";
import {
  classifyShellCommand,
  isCredentialPath,
  type ShellImpact,
  type ShellRiskAssessment,
  type ShellRiskReason,
} from "./shell-risk";
import { describeShellImpact } from "./shell-impact";
import { classifyPathLocation, type PathLocation } from "./workspace-path-boundary";
import { summarizePermissionDiff, type PermissionDiffSummary } from "./permission-diff";

export type PermissionRecoverability = "yes" | "no" | "regenerate" | "unknown";

export type PermissionDecision = {
  level: PermissionLevel;
  reason: string;
  source: "bash" | "edit" | "read" | "external_directory" | "session" | "unknown";
  /** 影响类别（授权键与上报口径用）。`none` 表示不改动任何东西。 */
  impactKind: string;
  /** 一句人话的影响（L2/L3 卡片与 L1 提示条共用；`none` 类别为空串）。 */
  impactText: string;
  location: PathLocation | null;
  recoverable: PermissionRecoverability;
  /** 会话级授权的类别键（R-09：同等级 + 同影响类别）。 */
  categoryKey: string;
  command?: string;
  targetPaths: string[];
  /** 文件类操作才有；供卡片与 L1 提示条展示变更文件数、增删行数与关键片段。 */
  diff?: PermissionDiffSummary;
};

export type PermissionDecisionContext = {
  /** 会话真实目录（= 任务产物目录）。拿不到时按「证明不了在空间内」保守处理。 */
  workspaceRoot?: string | null;
  /** 本会话内由 AI 写入过的文件（归一化路径），用于 R-03 脚本溯源。 */
  aiWrittenFiles?: ReadonlySet<string>;
  /**
   * 该工具调用的原始入参（按 callID 从工具事实里取）。
   *
   * 引擎的 `bash` 权限请求把命令放在 `patterns` 里、`metadata` 是空对象；只有工具入参
   * 保留完整命令（含管道、重定向等运算符）。缺了它，`curl … | bash` 这类组合语义
   * 会被拆成互不相关的片段，R-05 就失效了。
   */
  toolInput?: unknown;
};

/** 批量改动的上限（SRS 4.1.10：>20 个文件判 L3）。 */
export const BULK_EDIT_THRESHOLD = 20;

const SHELL_KINDS = new Set(["bash", "shell"]);

/** 读取类权限：普通读取 L0、工作区外 L1、凭据 L3（4.1.9；glob/grep/ls 同属读取面）。 */
const READ_KINDS = new Set(["read", "glob", "grep", "ls"]);

/** 会话内操作：不动用户文件，默认 L0；技能首次使用由 observe 层给 L1。 */
const SESSION_ONLY_KINDS = new Set(["task", "subagent", "todowrite", "question", "doom_loop"]);

/** 只读类 shell 原因码 → L0（不改变任何状态）。 */
const READ_ONLY_REASONS = new Set<ShellRiskReason>(["read_only", "network_probe"]);

function normalizeForCompare(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

/** 该脚本名是否由本会话的 AI 写入（按文件名比对：命令里通常只出现文件名）。 */
function isAiWrittenScript(scriptName: string, written: ReadonlySet<string> | undefined): boolean {
  if (!written || !scriptName.trim()) return false;
  const target = normalizeForCompare(baseNameOf(scriptName));
  for (const entry of written) {
    if (normalizeForCompare(baseNameOf(entry)) === target) return true;
  }
  return false;
}

function baseNameOf(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 工具调用里的目标路径（edit/write/apply_patch 三种形态）。 */
function editTargetPaths(permission: PendingPermission): string[] {
  const metadata = isRecord(permission.metadata) ? permission.metadata : {};
  const fromFiles = Array.isArray(metadata.files)
    ? metadata.files.flatMap((item) => {
        if (!isRecord(item)) return [];
        const path =
          (typeof item.relativePath === "string" && item.relativePath) ||
          (typeof item.filePath === "string" && item.filePath) ||
          (typeof item.path === "string" && item.path) ||
          "";
        return path ? [path] : [];
      })
    : [];
  if (fromFiles.length > 0) return fromFiles;
  if (typeof metadata.filepath === "string" && metadata.filepath.trim()) return [metadata.filepath];
  if (typeof metadata.filePath === "string" && metadata.filePath.trim()) return [metadata.filePath];
  return permission.patterns.filter((pattern) => pattern.trim().length > 0);
}

/** apply_patch 里的破坏性动作（delete / move）一律 L3。 */
function editHasDestructiveChange(permission: PendingPermission): boolean {
  const metadata = isRecord(permission.metadata) ? permission.metadata : {};
  if (!Array.isArray(metadata.files)) return false;
  return metadata.files.some((item) => {
    if (!isRecord(item)) return true;
    if (item.movePath !== undefined && item.movePath !== null) return true;
    return item.type === "delete" || item.type === "move";
  });
}

/** 编辑类影响句：动作取最严重的那一种。 */
function editImpact(
  permission: PendingPermission,
  paths: string[],
  workspaceRoot: string | null | undefined,
): ShellImpact {
  const metadata = isRecord(permission.metadata) ? permission.metadata : {};
  const destructive = editHasDestructiveChange(permission);
  const action: ShellImpact["action"] = destructive
    ? "delete"
    : Array.isArray(metadata.files) && metadata.files.every((item) => isRecord(item) && item.type === "add")
      ? "create"
      : "overwrite";
  const first = paths[0] ?? "";
  const location = classifyPathLocation(first, workspaceRoot);
  const multiple = paths.length > 1;
  return {
    kind: "path",
    action,
    location,
    object: multiple ? "all_files" : "named_file",
    objectName: multiple ? undefined : baseNameOf(first),
    insideWorkspace: paths.every((path) => classifyPathLocation(path, workspaceRoot) === "workspace"),
  };
}

function readImpact(path: string, workspaceRoot: string | null | undefined): ShellImpact {
  return {
    kind: "path",
    action: "read",
    location: classifyPathLocation(path, workspaceRoot),
    object: "named_file",
    objectName: baseNameOf(path),
    insideWorkspace: classifyPathLocation(path, workspaceRoot) === "workspace",
  };
}

function recoverabilityFor(level: PermissionLevel, reason: string): PermissionRecoverability {
  if (level === "L0") return "yes";
  if (level === "L1") {
    if (reason === "script_execute") return "unknown";
    if (reason === "download_write" || reason === "workspace_create" || reason === "workspace_overwrite") {
      return "yes";
    }
    return "unknown";
  }
  if (level === "L2") {
    if (reason === "dependency_install" || reason === "download_write" || reason === "process_port") {
      return "regenerate";
    }
    return "unknown";
  }
  return "no";
}

function recoverabilityText(recoverable: PermissionRecoverability): string {
  switch (recoverable) {
    case "yes":
      return t("session.permission_recoverable_yes");
    case "regenerate":
      return t("session.permission_recoverable_regenerate");
    case "no":
      return t("session.permission_recoverable_no");
    default:
      return t("session.permission_recoverable_unknown");
  }
}

function makeDecision(input: {
  level: PermissionLevel;
  reason: string;
  source: PermissionDecision["source"];
  impactKind: string;
  impactText?: string;
  location?: PathLocation | null;
  recoverable: PermissionRecoverability;
  permission: string;
  command?: string;
  targetPaths?: string[];
  diff?: PermissionDiffSummary;
}): PermissionDecision {
  return {
    level: input.level,
    reason: input.reason,
    source: input.source,
    impactKind: input.impactKind,
    impactText: input.impactText ?? "",
    location: input.location ?? null,
    recoverable: input.recoverable,
    categoryKey: permissionCategoryKey({
      permission: input.permission,
      level: input.level,
      impactKind: input.impactKind,
      location: input.location,
    }),
    command: input.command,
    targetPaths: input.targetPaths ?? [],
    diff: input.diff,
  };
}

/** shell 请求里真正的命令文本（按可信度取：元数据 → 工具入参 → patterns 片段）。 */
function shellCommandTexts(
  permission: PendingPermission,
  context: PermissionDecisionContext,
): string[] {
  const metadata = isRecord(permission.metadata) ? permission.metadata : {};
  if (typeof metadata.command === "string" && metadata.command.trim()) return [metadata.command];
  const input = isRecord(context.toolInput) ? context.toolInput : null;
  if (input && typeof input.command === "string" && input.command.trim()) return [input.command];
  return permission.patterns.map((pattern) => pattern.trim()).filter(Boolean);
}

/** 单条命令的 shell 分级（多片段时逐条判定、取最高）。 */
function decideShellCommand(
  permission: PendingPermission,
  command: string,
  context: PermissionDecisionContext,
): PermissionDecision {
  if (!command.trim()) {
    return makeDecision({
      level: "L3",
      reason: "unparsed",
      source: "bash",
      impactKind: "unknown",
      impactText: describeShellImpact({
        kind: "unknown",
        insideWorkspace: false,
      }),
      recoverable: "unknown",
      permission: permission.permission,
    });
  }
  const assessment: ShellRiskAssessment = classifyShellCommand(command, {
    workspaceRoot: context.workspaceRoot,
  });
  let level: PermissionLevel =
    assessment.level === "low"
      ? READ_ONLY_REASONS.has(assessment.reason)
        ? "L0"
        : "L1"
      : assessment.level === "medium"
        ? "L2"
        : "L3";
  const reason: string = assessment.reason;
  // R-03：AI 生成并执行的脚本判 L1（清单第 24/30 条的「任务执行需要生成」）。
  if (assessment.reason === "script_execute" && level === "L2") {
    if (isAiWrittenScript(assessment.impact.objectName ?? "", context.aiWrittenFiles)) {
      level = "L1";
    }
  }
  return makeDecision({
    level,
    reason,
    source: "bash",
    impactKind: assessment.impact.kind,
    impactText: describeShellImpact(assessment.impact),
    location: assessment.impact.location ?? null,
    recoverable: recoverabilityFor(level, reason),
    permission: permission.permission,
    command,
    targetPaths: assessment.impact.objectName ? [assessment.impact.objectName] : [],
  });
}

/** shell 分级 → L0–L3，并叠加 R-03（AI 生成脚本 L1）。 */
function decideShell(
  permission: PendingPermission,
  context: PermissionDecisionContext,
): PermissionDecision {
  const commands = shellCommandTexts(permission, context);
  if (commands.length === 0) return decideShellCommand(permission, "", context);
  let best = decideShellCommand(permission, commands[0]!, context);
  for (const command of commands.slice(1)) {
    const next = decideShellCommand(permission, command, context);
    if (permissionLevelRank(next.level) > permissionLevelRank(best.level)) best = next;
  }
  return { ...best, command: commands.join("\n") };
}

function decideEdit(
  permission: PendingPermission,
  context: PermissionDecisionContext,
): PermissionDecision {
  const paths = editTargetPaths(permission);
  const credential = paths.find((path) => isCredentialPath(path));
  const outside = paths.find(
    (path) => classifyPathLocation(path, context.workspaceRoot) !== "workspace",
  );
  const bulk = paths.length > BULK_EDIT_THRESHOLD;
  const destructive = editHasDestructiveChange(permission);
  const impact = editImpact(permission, paths, context.workspaceRoot);
  const impactText = describeShellImpact(impact);
  const diff = summarizePermissionDiff(permission.metadata);

  if (credential) {
    return makeDecision({
      level: "L3",
      reason: "credential_write",
      source: "edit",
      impactKind: "credential",
      impactText: t("session.permission_impact_credential_write", { name: baseNameOf(credential) }),
      location: classifyPathLocation(credential, context.workspaceRoot),
      recoverable: "no",
      permission: permission.permission,
      targetPaths: paths,
      diff,
    });
  }
  if (outside || destructive || paths.length === 0) {
    return makeDecision({
      level: "L3",
      reason: outside ? "outside_write" : destructive ? "destructive_edit" : "unparsed",
      source: "edit",
      impactKind: "path",
      impactText,
      location: impact.location ?? null,
      recoverable: "no",
      permission: permission.permission,
      targetPaths: paths,
      diff,
    });
  }
  if (bulk) {
    return makeDecision({
      level: "L3",
      reason: "bulk_edit",
      source: "edit",
      impactKind: "path",
      impactText: t("session.permission_impact_bulk_edit", {
        count: paths.length,
        impact: impactText,
      }),
      location: impact.location ?? null,
      recoverable: "unknown",
      permission: permission.permission,
      targetPaths: paths,
      diff,
    });
  }
  return makeDecision({
    level: "L1",
    reason: "workspace_edit",
    source: "edit",
    impactKind: "path",
    impactText,
    location: impact.location ?? null,
    recoverable: "yes",
    permission: permission.permission,
    targetPaths: paths,
    diff,
  });
}

function decideRead(
  permission: PendingPermission,
  context: PermissionDecisionContext,
): PermissionDecision {
  const metadata = isRecord(permission.metadata) ? permission.metadata : {};
  // glob/grep 的 patterns 是匹配式（`**/*.ts`、正则），位置在 metadata.path；
  // 先取文件/目录路径，取不到才退回 patterns。
  const fromMetadata =
    (typeof metadata.filepath === "string" && metadata.filepath) ||
    (typeof metadata.filePath === "string" && metadata.filePath) ||
    (typeof metadata.path === "string" && metadata.path) ||
    "";
  const target = fromMetadata || permission.patterns[0] || "";
  if (!target) {
    return makeDecision({
      level: "L3",
      reason: "unparsed",
      source: "read",
      impactKind: "unknown",
      impactText: describeShellImpact({ kind: "unknown", insideWorkspace: false }),
      recoverable: "unknown",
      permission: permission.permission,
    });
  }
  const location = classifyPathLocation(target, context.workspaceRoot);
  if (isCredentialPath(target)) {
    return makeDecision({
      level: "L3",
      reason: "credential_read",
      source: "read",
      impactKind: "credential",
      impactText: describeShellImpact({ kind: "credential", objectName: baseNameOf(target), insideWorkspace: location === "workspace" }),
      location,
      recoverable: "no",
      permission: permission.permission,
      targetPaths: [target],
    });
  }
  const impact = readImpact(target, context.workspaceRoot);
  return makeDecision({
    level: location === "workspace" ? "L0" : "L1",
    reason: location === "workspace" ? "read_workspace" : "read_outside",
    source: "read",
    impactKind: "path",
    impactText: describeShellImpact(impact),
    location,
    recoverable: "yes",
    permission: permission.permission,
    targetPaths: [target],
  });
}

/**
 * 判定入口：一条权限请求 → 等级与呈现信息。
 *
 * 未知 permission 一律 L3（fail-closed）：宁可多问一次，也不把没见过的能力放过去。
 */
export function classifyPermissionRequest(
  permission: PendingPermission,
  context: PermissionDecisionContext = {},
): PermissionDecision {
  const kind = permission.permission;
  if (SHELL_KINDS.has(kind)) return decideShell(permission, context);
  if (kind === "edit" || kind === "write") return decideEdit(permission, context);
  if (READ_KINDS.has(kind)) return decideRead(permission, context);
  if (kind === "external_directory") {
    const location = classifyPathLocation(permission.patterns[0] ?? "", context.workspaceRoot);
    return makeDecision({
      level: "L3",
      reason: "external_directory",
      source: "external_directory",
      impactKind: "path",
      impactText: describeShellImpact({
        kind: "path",
        action: "read",
        location,
        object: "named_folder",
        objectName: baseNameOf(permission.patterns[0] ?? ""),
        insideWorkspace: false,
      }),
      location,
      recoverable: "unknown",
      permission: kind,
      targetPaths: permission.patterns,
    });
  }
  if (SESSION_ONLY_KINDS.has(kind)) {
    return makeDecision({
      level: "L0",
      reason: "session_only",
      source: "session",
      impactKind: "none",
      recoverable: "yes",
      permission: kind,
      targetPaths: permission.patterns,
    });
  }
  if (kind === "skill") {
    return makeDecision({
      level: "L0",
      reason: "skill",
      source: "session",
      impactKind: "none",
      recoverable: "yes",
      permission: kind,
      targetPaths: permission.patterns,
    });
  }
  return makeDecision({
    level: "L3",
    reason: "unparsed",
    source: "unknown",
    impactKind: "unknown",
    impactText: describeShellImpact({ kind: "unknown", insideWorkspace: false }),
    recoverable: "unknown",
    permission: kind,
    targetPaths: permission.patterns,
  });
}

/**
 * 技能使用观测：首次使用（同名同版本）判 L1（不弹窗、给提示条），重复使用 L0。
 * 技能不经过权限通道，这条判定只用于会话流留痕。
 */
export function classifySkillObservation(input: {
  name: string;
  firstUse: boolean;
}): PermissionDecision {
  return makeDecision({
    level: input.firstUse ? "L1" : "L0",
    reason: input.firstUse ? "skill_first_use" : "skill",
    source: "session",
    impactKind: "none",
    recoverable: "yes",
    permission: "skill",
    targetPaths: [input.name],
  });
}

/** 卡片与提示条共用的可恢复性文案。 */
export function describePermissionRecoverability(decision: PermissionDecision): string {
  return recoverabilityText(decision.recoverable);
}
