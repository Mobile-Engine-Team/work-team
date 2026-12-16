import type {
  WorkspaceModelPurpose,
  WorkspaceModelReadinessSnapshot,
} from "@/react-app/domains/connections/workspace-model-readiness";

/**
 * 模型就绪诊断埋点。
 *
 * 背景：`model_readiness.*` 全部终态在界面上一律呈现成同一句「无法连接此工作空间
 * 的模型运行时」，`failureReason` 与协调器快照里那条可读的 `error` 没有任何消费方
 * （见 `docs/fix-records/2026-09-30-first-send-workspace-model-runtime-unreachable.md`
 * 的遗留风险）。结果是一条终态报出来之后，分不清它是
 *
 *   - `unreachable` + 端点解析失败（连接抖了）
 *   - `unreachable` + `runtime-incomplete`（引擎还没读到新投影）
 *   - `unreachable` + provider.list 读失败（超时 / 5xx / 形状异常）
 *   - `auth-required` / `empty`（业务事实）
 *
 * 于是「到底多频繁、是哪一类」无法计数，只能靠推断。本模块只做一件事：把这三类
 * 事实按同一前缀打成**一行结构化日志**，让现场可从 `renderer.log` 直接 grep 与计数。
 *
 * 通道选择：`console.*` 是唯一同时覆盖 dev 与打包态的渲染层出口——Electron 主进程
 * 的 `webContents.on("console-message")`（`apps/desktop/electron/main.mjs`）会把页面
 * console 全量镜像进 `<userData>/logs/renderer.log`，不需要新开关、不需要新通道。
 * `shell/debug-logger.ts` 只在 dev 生效（`import.meta.env` 门控），不满足「现场可
 * 计数」的诉求，故不采用。
 *
 * 脱敏：只记工作区 id（非密）、用途、状态、reason、attempt，以及错误对象自身的
 * message。**不记** baseUrl / token / 端点 URL / 凭据——它们的失败语义已由
 * `failureReason` 表达。
 */

/** 统一前缀：现场 grep 这一条即可捞出全部模型就绪诊断。 */
export const MODEL_READINESS_DIAGNOSTIC_PREFIX = "[model-readiness]";

export type ModelReadinessDiagnosticEvent =
  /** 端点解析不出来（`endpointForWorkspace` 返回 null，含 ref 被断开态清空）。 */
  | "endpoint-unresolved"
  /** 协调器走完有界重试仍落到非 ready 终态。 */
  | "prepare-not-ready"
  /** 首发准备失败（重试层用尽或业务终态直接抛出）。 */
  | "first-send-failed";

export type ModelReadinessDiagnostic = {
  event: ModelReadinessDiagnosticEvent;
  workspaceId: string;
  workspaceKind?: "local" | "remote";
  purpose?: WorkspaceModelPurpose;
  status?: WorkspaceModelReadinessSnapshot["status"];
  failureReason?: WorkspaceModelReadinessSnapshot["failureReason"];
  attempt?: number;
  maxRetries?: number;
  retries?: number;
  /**
   * 调用方是否带了显式端点（发送路径会带）。用于区分「端点解析失败」与「端点有效
   * 但引擎读不通」——这两类的处置完全不同，而界面文案一样。
   */
  explicitEndpoint?: boolean;
  error?: string | null;
};

/** 日志写入出口；测试注入以断言精确文本，其余场景用 `console.warn`。 */
export type ModelReadinessDiagnosticWriter = (line: string) => void;

const defaultWriter: ModelReadinessDiagnosticWriter = (line) => {
  // warn 而非 log/info：Electron 的 console-message 会带 level 落盘，
  // 便于在 renderer.log 里按级别筛「模型就绪异常」。
  console.warn(line);
};

/** 单行、稳定字段顺序：同一事件在不同现场可直接 diff。 */
export function formatModelReadinessDiagnostic(input: ModelReadinessDiagnostic): string {
  const fields: string[] = [`event=${input.event}`, `workspace=${input.workspaceId || "(none)"}`];
  if (input.workspaceKind) fields.push(`kind=${input.workspaceKind}`);
  if (input.purpose) fields.push(`purpose=${input.purpose}`);
  if (input.status) fields.push(`status=${input.status}`);
  if (input.failureReason) fields.push(`reason=${input.failureReason}`);
  if (input.explicitEndpoint !== undefined) {
    fields.push(`explicitEndpoint=${input.explicitEndpoint ? "yes" : "no"}`);
  }
  if (input.retries !== undefined) fields.push(`retries=${input.retries}`);
  if (input.attempt !== undefined) {
    // maxRetries 只在拿到完整快照时才有；loader 内部的 attempt 没有上限可报，
    // 这时只报 attempt，不要产出 `attempt=0/?` 这种半截值。
    fields.push(
      input.maxRetries === undefined
        ? `attempt=${input.attempt}`
        : `attempt=${input.attempt}/${input.maxRetries}`,
    );
  }
  // 错误放在最后并压掉换行：message 常带堆栈/多行，压成一行才能 grep。
  const error = input.error?.trim();
  if (error) fields.push(`error=${error.replace(/\s+/g, " ")}`);
  return `${MODEL_READINESS_DIAGNOSTIC_PREFIX} ${fields.join(" ")}`;
}

export function logModelReadinessDiagnostic(
  input: ModelReadinessDiagnostic,
  writer: ModelReadinessDiagnosticWriter = defaultWriter,
): void {
  writer(formatModelReadinessDiagnostic(input));
}
