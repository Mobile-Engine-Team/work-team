// Extensions 扩展字段组装与校验：多轮会话追踪（session_id / run_id）与用户溯源
//（user_custom_info = 客户端 IP + 用户名）。
//
// wire key 以 Go SDK v1.13.1 源码为准（PDF 正文用 PascalCase 描述，实际 JSON key 是
// snake_case）；user_custom_info 的值是 JSON 字符串，字段为大写 IP / Username。
// 校验规则对齐 SDK 的 UserCustomInfo.Validate：
//   - IP 需为合法 IPv4/IPv6；
//   - Username 长度（UTF-8 字节）需 < 128；
//   - IP 与 Username 至少其一，两者皆空/皆非法则不传该字段。

/** Extensions 的 wire key（对齐 Go SDK ExtensionsKey_*）。 */
export const ExtensionsKey = {
  RUN_ID: "run_id",
  SESSION_ID: "session_id",
  USER_CUSTOM_INFO: "user_custom_info",
} as const;

/** Username 长度上限（字节）：SDK 要求 < 128。 */
const USERNAME_MAX_BYTES = 128;

export interface UserCustomInfoInput {
  ip?: string | undefined;
  username?: string | undefined;
}

export interface ExtensionsInput extends UserCustomInfoInput {
  /** 会话 ID：同一会话的所有轮次保持一致，攻击日志按会话维度聚合。 */
  sessionId?: string | undefined;
  /** 会话轮次 ID：标识单次对话轮次（一条消息 / 一次工具调用）。 */
  runId?: string | undefined;
}

function isValidIpv4(value: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!m) return false;
  // String(Number(g)) === g 顺带拒绝前导零（与 Go net.ParseIP 口径一致）。
  return m.slice(1).every((g) => Number(g) <= 255 && String(Number(g)) === g);
}

function isValidIpv6(value: string): boolean {
  if (!/^[0-9a-fA-F:]+$/.test(value) || !value.includes(":")) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const groups = (s: string | undefined): string[] => (s ? s.split(":") : []);
  const all = [...groups(halves[0]), ...(halves.length === 2 ? groups(halves[1]) : [])];
  if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
  // 有 :: 压缩时组数必须 < 8；无压缩时必须恰好 8 组。
  return halves.length === 2 ? all.length < 8 : all.length === 8;
}

function isValidIp(value: string): boolean {
  return isValidIpv4(value) || isValidIpv6(value);
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * 组装 user_custom_info（JSON 字符串）。非法字段丢弃、合法字段保留；
 * 两者皆空/皆非法返回 undefined（调用方不传该字段）。
 */
export function buildUserCustomInfo(input: UserCustomInfoInput): string | undefined {
  const ip = (input.ip ?? "").trim();
  const username = (input.username ?? "").trim();
  const validIp = ip.length > 0 && isValidIp(ip) ? ip : undefined;
  const validUsername =
    username.length > 0 && utf8Length(username) < USERNAME_MAX_BYTES ? username : undefined;
  if (validIp === undefined && validUsername === undefined) return undefined;
  return JSON.stringify({
    ...(validIp !== undefined ? { IP: validIp } : {}),
    ...(validUsername !== undefined ? { Username: validUsername } : {}),
  });
}

/**
 * 组装整条 Extensions。所有字段皆空时返回 undefined（请求不带 Extensions）。
 */
export function buildExtensions(input: ExtensionsInput): Record<string, string> | undefined {
  const extensions: Record<string, string> = {};
  const sessionId = (input.sessionId ?? "").trim();
  const runId = (input.runId ?? "").trim();
  if (sessionId.length > 0) extensions[ExtensionsKey.SESSION_ID] = sessionId;
  if (runId.length > 0) extensions[ExtensionsKey.RUN_ID] = runId;
  const userCustomInfo = buildUserCustomInfo(input);
  if (userCustomInfo !== undefined) extensions[ExtensionsKey.USER_CUSTOM_INFO] = userCustomInfo;
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}
