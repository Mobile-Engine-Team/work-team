/** 网络检测项与状态的唯一枚举来源；主进程与渲染层共用。 */
export const NETWORK_CHECK_ITEM_IDS = Object.freeze([
  "proxy",
  "hosts",
  "service",
  "tcp",
  "packet-loss",
]);

export const NETWORK_CHECK_STATUSES = Object.freeze(["pass", "fail", "skipped"]);
