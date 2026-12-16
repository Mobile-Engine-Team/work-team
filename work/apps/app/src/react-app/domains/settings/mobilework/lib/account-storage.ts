const AUDIT_KEY = "mobilework.account.loginAudit";
const PHONE_KEY = "mobilework.account.phone";
const AVATAR_KEY_PREFIX = "mobilework.account.avatar.";

export type LoginAuditEntry = {
  at: string;
  device: string;
  detail: string;
};

function safeRead<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 写入是否成功。本机存储写不进（配额满、隐私模式等）时返回 false，调用方须自己决定怎么告知用户。 */
function safeWrite(key: string, value: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function readLoginAudit(): LoginAuditEntry[] {
  return safeRead<LoginAuditEntry[]>(AUDIT_KEY, []);
}

export function appendLoginAudit(entry: Omit<LoginAuditEntry, "at"> & { at?: string }) {
  const next: LoginAuditEntry = {
    at: entry.at ?? new Date().toISOString(),
    device: entry.device,
    detail: entry.detail,
  };
  const list = [next, ...readLoginAudit()].slice(0, 20);
  safeWrite(AUDIT_KEY, list);
}

export function readBoundPhone(): string | null {
  const value = safeRead<string | null>(PHONE_KEY, null);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function writeBoundPhone(phone: string | null) {
  safeWrite(PHONE_KEY, phone?.trim() || null);
}

export function resolveDeviceLabel(): string {
  if (typeof navigator === "undefined") return "当前设备";
  const ua = navigator.userAgent;
  if (/Macintosh/i.test(ua)) return "macOS 设备";
  if (/Windows/i.test(ua)) return "Windows 设备";
  if (/Linux/i.test(ua)) return "Linux 设备";
  return "当前设备";
}

/**
 * 本人头像按账号分开存：同一台机器上换账号要换头像，且头像是 240×240 PNG 的数据地址
 * （约几十 KB），放本机存储即可，不上云。
 */
function avatarKey(accountId: string): string {
  return `${AVATAR_KEY_PREFIX}${accountId}`;
}

/** 读本机保存的头像；没有、账号为空或存的内容不像图片数据地址时返回 null。 */
export function readAccountAvatar(accountId: string): string | null {
  if (!accountId) return null;
  const value = safeRead<string | null>(avatarKey(accountId), null);
  return typeof value === "string" && value.startsWith("data:image/") ? value : null;
}

/** 存头像。写不进时返回 false——界面必须据此提示失败，不能装作保存成功。 */
export function writeAccountAvatar(accountId: string, dataUrl: string): boolean {
  if (!accountId) return false;
  return safeWrite(avatarKey(accountId), dataUrl);
}
