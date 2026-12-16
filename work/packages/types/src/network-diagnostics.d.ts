export type NetworkCheckItemId = "proxy" | "hosts" | "service" | "tcp" | "packet-loss";

export type NetworkCheckStatus = "pass" | "fail" | "skipped";

export type NetworkCheckItem = {
  id: NetworkCheckItemId;
  status: NetworkCheckStatus;
  /** 实际观测值（状态码 / IP / 端口 / 丢包率）；没有则为 null。 */
  observed: string | null;
  durationMs: number | null;
  /** 排障用的原始原因（错误码等），不直接展示给用户。 */
  diagnostic: string | null;
};

export type NetworkCheckProxy =
  | { kind: "none"; address: null }
  | { kind: "http" | "https"; address: string };

export type NetworkCheckTarget = {
  endpoint: string;
  host: string;
  port: number;
  protocol: "https" | "http";
  proxy: NetworkCheckProxy;
};

export type NetworkCheckReport = {
  checkedAt: number;
  overall: "pass" | "fail";
  target: NetworkCheckTarget;
  items: NetworkCheckItem[];
};

export const NETWORK_CHECK_ITEM_IDS: readonly NetworkCheckItemId[];

export const NETWORK_CHECK_STATUSES: readonly NetworkCheckStatus[];
