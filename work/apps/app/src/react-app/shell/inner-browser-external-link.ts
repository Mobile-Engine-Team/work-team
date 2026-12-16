/**
 * 内置浏览器侧栏的外链处理（纯逻辑，便于单测）。
 *
 * 用户主动点击的外链被壳导航守卫拦下后，主进程把它转交渲染层；这里决定去哪个浏览器
 * 打开：有可归属的任务 → 该任务侧栏的内置浏览器新标签；否则退回系统浏览器。
 */

/** 会话详情路由：#/workspace/<ws>/session/<sid> 或 #/session/<sid>。 */
const SESSION_HASH_PATTERN = /^#\/(?:workspace\/[^/]+\/)?session\/([^/?#]+)/;

/** 从 HashRouter 地址里解出当前任务 id；列表页等无任务详情的路由返回 null。 */
export function sessionIdFromLocationHash(hash: string): string | null {
  const match = SESSION_HASH_PATTERN.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export type SidePanelExternalLinkOutcome = "ignored" | "side-browser" | "system-browser";

export type SidePanelExternalLinkDeps = {
  /** 触发时的 HashRouter 地址，用于解析当前任务。 */
  currentHash: string;
  /** 在任务侧栏的内置浏览器里打开；命中已有浏览器时由主进程新开标签。 */
  openUrl: (sessionId: string, url: string) => Promise<{ ok: boolean }>;
  /** 退路：交系统默认浏览器打开。 */
  openExternal: (url: string) => Promise<void> | void;
};

/**
 * 打开被守卫拦下的用户外链。非 http(s) 协议不处理；没有可归属任务或侧栏浏览器
 * 打开失败时退回系统浏览器。
 */
export async function openExternalLinkFromSidePanel(
  rawUrl: string | undefined | null,
  deps: SidePanelExternalLinkDeps,
): Promise<SidePanelExternalLinkOutcome> {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!/^https?:\/\//i.test(url)) return "ignored";

  const sessionId = sessionIdFromLocationHash(deps.currentHash);
  if (!sessionId) {
    await deps.openExternal(url);
    return "system-browser";
  }
  try {
    const result = await deps.openUrl(sessionId, url);
    if (result.ok) return "side-browser";
  } catch {
    // 侧栏浏览器不可用时走系统浏览器兜底。
  }
  await deps.openExternal(url);
  return "system-browser";
}
