import { getIdentitySnapshot } from "./execution-identity";
import { isDesktopRuntime } from "../utils";
import { readWebSessionAccountId } from "./web-session";

const PREFS_STORAGE_KEY = "openwork.preferences";

export function prefsStorageKeyFor(accountId: string | null): string {
  const id = (accountId ?? "").trim();
  return !id || id === "default" ? `${PREFS_STORAGE_KEY}.signed-out` : `${PREFS_STORAGE_KEY}.${id}`;
}

/** 桌面只认已提交身份；网页复用 auth:current 的会话来源。 */
export function currentPrefsStorageKey(): string {
  if (!isDesktopRuntime()) return prefsStorageKeyFor(readWebSessionAccountId());
  const snapshot = getIdentitySnapshot();
  return prefsStorageKeyFor(snapshot.phase === "idle" ? snapshot.identity?.accountId ?? null : null);
}
