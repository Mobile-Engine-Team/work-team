import { getMcpServerName, type McpDirectoryInfo } from "../../../app/constants";

const EXTENSION_DISABLED_KEY_PREFIX = "openwork.extension.disabled.";
const EXTENSION_ENABLED_KEY_PREFIX = "openwork.extension.enabled.";
export const MOBILEWORK_EXTENSION_STATE_CHANGED = "openwork:extension-state-changed";

export function getExtensionId(entry: McpDirectoryInfo): string {
  return entry.id ?? entry.serverName ?? getMcpServerName(entry);
}

export function isOpenWorkExtensionEnabled(entry: McpDirectoryInfo): boolean {
  if (typeof window === "undefined") return Boolean(entry.defaultEnabled);
  const id = getExtensionId(entry);
  if (!entry.defaultEnabled) return window.localStorage.getItem(`${EXTENSION_ENABLED_KEY_PREFIX}${id}`) === "1";
  return window.localStorage.getItem(`${EXTENSION_DISABLED_KEY_PREFIX}${id}`) !== "1";
}
