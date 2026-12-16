/**
 * 左边栏会话行「运行状态」判定(纯函数,便于单测)。
 *
 * 见 `apps/app/pr/mobilework-sidebar-session-status.md` §4:5 态互斥,按优先级
 * 取第一命中——报错 > 待确认 > 执行中 > 已完成未查看 > 已查看/无交付物结束。
 *
 * 活跃态(error/waiting/thinking/responding/compacting)来自
 * `session-activity-store`(工作区级事件流维护);交付物(hasResultFile/completedAt)
 * 来自 openwork-server 的 per-session 汇总端点;已读(viewedAt)来自前端本地 store。
 */
export type SidebarSessionStateKind =
  | "error"
  | "waiting"
  | "running"
  | "done_unseen"
  | "done_seen";

export type SidebarSessionState = {
  kind: SidebarSessionStateKind;
  /** 仅 done_seen 携带:会话结束时间的 `HH:mm`(见 formatEndTime)。 */
  endTime?: string;
};

export type SidebarSessionDeliverable = {
  count: number;
  /** 最后一次产出 result_file 的时间戳(ms)。 */
  lastAt: number;
  /** 该会话最近一次运行是否以报错收场(非选中工作区的「报错」态兜底来源)。 */
  errored?: boolean;
};

export type ResolveSidebarSessionStateInput = {
  /** session-activity-store 的活跃态;缺省视为 idle。 */
  activityStatus: string | undefined;
  /** 该会话的交付物汇总;无则视为未产出。 */
  deliverable: SidebarSessionDeliverable | undefined;
  /** 本地记录的「已查看」时间戳(ms);未查看为 undefined/0。 */
  viewedAt: number | undefined;
  /** 会话最后活动时间(ms),用作 completedAt 兜底与结束时间来源。 */
  updatedAt: number | undefined;
  /**
   * MAF 连接暂停(timeout/reconnecting/failed)。降级拦下时本轮未正常完成,
   * 按「执行失败」计入筛选与侧栏状态，避免落到 done_* 被筛成「执行成功」。
   */
  mafPaused?: boolean;
  /** 注入「当前时间」便于测试;缺省用 Date.now()。 */
  now?: number;
};

const BUSY_RUNNING = new Set(["thinking", "responding", "compacting"]);

/** 会话结束时间格式化为本地 `HH:mm`;无有效时间戳返回空串。 */
export function formatEndTime(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function resolveSidebarSessionState(
  input: ResolveSidebarSessionStateInput,
): SidebarSessionState {
  const status = input.activityStatus;

  // 1) 报错 —— 运行异常最高优先。
  if (status === "error") return { kind: "error" };

  // 2) 待确认 —— HITL / 权限确认。
  if (status === "waiting") return { kind: "waiting" };

  // 3) 执行中 —— thinking/responding/compacting。
  if (status && BUSY_RUNNING.has(status)) return { kind: "running" };

  // 3a) MAF 连接暂停 —— 消息未真正发出/完成，按执行失败计入筛选与侧栏状态。
  if (input.mafPaused) return { kind: "error" };

  // 非忙非错(idle 或未知)——落到结束态。
  const hasResultFile = (input.deliverable?.count ?? 0) > 0;
  const completedAt = input.deliverable?.lastAt || input.updatedAt || 0;
  const viewedAt = input.viewedAt ?? 0;

  // 3b) 报错(settled)—— 非选中工作区无 SSE 实时 error,靠交付物汇总里的 errored
  //     兜底(最近一次运行以报错收场)。选中工作区已在上面被实时 error 命中。
  if (input.deliverable?.errored) {
    return { kind: "error" };
  }

  // 4) 已完成未查看 —— 有交付物且「已读时间」早于「完成时间」。
  if (hasResultFile && viewedAt < completedAt) {
    return { kind: "done_unseen" };
  }

  // 5) 已查看 / 无交付物结束 —— 展示结束时间 HH:mm。
  return { kind: "done_seen", endTime: formatEndTime(completedAt) };
}
