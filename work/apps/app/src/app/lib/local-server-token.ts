/** 桌面客户端优先使用所有者凭据；普通客户端凭据不能应答权限请求。 */
export function resolveLocalServerToken(info: { ownerToken?: unknown; clientToken?: unknown }): string {
  const owner = typeof info.ownerToken === "string" ? info.ownerToken.trim() : "";
  const client = typeof info.clientToken === "string" ? info.clientToken.trim() : "";
  return owner || client;
}
