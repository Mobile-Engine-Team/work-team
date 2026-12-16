const WEB_SESSION_KEY = "mobilework.session";

/** 网页认证的持久会话；读取失败保持原 auth:current 的登出语义。 */
export function readWebSession(): unknown {
  try {
    const raw = localStorage.getItem(WEB_SESSION_KEY);
    return raw ? JSON.parse(raw) : { account: null };
  } catch {
    return { account: null };
  }
}

export function clearWebSession(): void {
  localStorage.removeItem(WEB_SESSION_KEY);
}

export function readWebSessionAccountId(): string | null {
  const session = readWebSession();
  if (!session || typeof session !== "object") return null;
  const account: unknown = Reflect.get(session, "account");
  if (!account || typeof account !== "object") return null;
  const id: unknown = Reflect.get(account, "id");
  return typeof id === "string" && id.trim() ? id.trim() : null;
}
