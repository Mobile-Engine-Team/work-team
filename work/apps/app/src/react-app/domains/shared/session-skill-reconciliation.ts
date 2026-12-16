/**
 * 自写入 reload 事件的抑制(ack)机制。
 *
 * 载体说明(对齐 2026-08-02 启动分析文档):该文档 §4.3 曾建议新建
 * `opencode-touched-directories.ts` 承载「引擎触碰目录追踪」,最终实现落在
 * 本文件(createSelfReloadSuppression / suppressSelfReloadEvents)+
 * session-route.tsx 的接线,未单独建文件——功能在,载体以本文件为准。
 *
 * 背景:app 自己安装专家/注册 agent 后已经做过引擎 reload,这些写入产生的
 * reload 事件(watcher / 服务端 API)再次被轮询到时,不应再弹「需要重新加载」。
 *
 * 旧实现是 6 秒时间窗(SELF_RELOAD_SUPPRESS_MS):watcher debounce(~750ms)+
 * 3s 轮询间隔叠加后,晚到事件会漏抑制;窗口内的真实外部变更又会被误吞。
 * 现为 seq ack(与服务端契约配套,指南 §4.1 不用时间窗口猜):
 * - 服务端 reload 成功时先把 watcher baseline 对齐到当前磁盘状态(自写入不再
 *   产生新事件),并在响应里带 eventCursor(reload 完成时的事件 store 全局 seq);
 * - 客户端把该 cursor 记为「已 ack 上限」,之后 seq <= cursor 的事件静默跳过,
 *   seq > cursor 的事件(reload 之后的真实变更)一律上抛。
 *
 * 与时间无关:事件无论晚到多久都能被准确 ack,也不会误伤新事件。
 */
export type SelfReloadSuppression = Map<string, number>;

export function createSelfReloadSuppression(): SelfReloadSuppression {
  return new Map();
}

/**
 * 记录某工作区「已 ack」的服务端事件 seq 上限。eventCursor 缺失(老服务端)时
 * 不登记——事件会走正常 auto-reload 静默消化,不会误弹错误。
 */
export function suppressSelfReloadEvents(
  suppression: SelfReloadSuppression,
  workspaceId: string,
  eventCursor?: number,
): void {
  if (typeof eventCursor !== "number") return;
  const id = workspaceId.trim();
  if (!id) return;
  const current = suppression.get(id) ?? 0;
  if (eventCursor > current) suppression.set(id, eventCursor);
}

/** 该事件是否已被 ack(seq 不超过自 reload 时记录的上限)。无 seq 的旧事件不抑制。 */
export function isSelfReloadEventSuppressed(
  suppression: SelfReloadSuppression,
  workspaceId: string,
  eventSeq?: number,
): boolean {
  if (typeof eventSeq !== "number") return false;
  const acked = suppression.get(workspaceId) ?? 0;
  return eventSeq <= acked;
}
