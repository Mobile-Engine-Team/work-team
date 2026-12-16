/**
 * zh 会话语言约束判定 —— mobilework-compaction-language 与
 * mobilework-language-policy 两个插件入口共享的判定逻辑（单一事实源）。
 *
 * 插件入口文件受 plugin-entry-exports 契约约束（只允许导出插件函数本身，
 * 引擎 legacy 加载器把每个 export 都当插件入口），helper 一律放本兄弟模块。
 */

// 与 apps/app 的 ZH_SESSION_LANGUAGE_SYSTEM_PROMPT 首行对应；该文案即检测标记，
// 改动需两侧同步（见 language-system-prompt.ts 的交叉引用注释）。
import type { ContextClient } from "./context-prompt-core.js";

export const ZH_SESSION_MARKER = "重要语言要求";

export type SessionMessage = {
  info: { role: string; system?: string };
  parts?: Array<{ type: string; synthetic?: boolean }>;
};

// 参数形状对齐引擎注入的 SDK v2 client：会话标识是顶层 `sessionID`，signal 走第二个
// options 参数；旧式嵌套 `{ path: { id } }` 会被 SDK 忽略并打 400（2026-11-04 修复）。
export type SessionMessagesClient = {
  session: {
    get?: ContextClient["session"]["get"];
    messages: (
      params: { sessionID: string; directory?: string },
      options?: { signal?: AbortSignal },
    ) => Promise<{ data?: SessionMessage[] }>;
  };
};

/**
 * 取出会话当前生效的中文语言约束段：找最后一条 UI 发送的 user 消息，
 * 其 system 按 mergeSystemPrompts 的 `\n\n` 分段，返回含标记的那一段。
 * 非中文会话（或没有任何 UI 消息）返回 undefined。
 */
export async function findZhLanguageConstraint(
  client: SessionMessagesClient,
  sessionID: string,
): Promise<string | undefined> {
  const result = await client.session.messages({ sessionID });
  const lastUiUserMessage = (result.data ?? [])
    .filter(
      (message) =>
        message.info.role === "user" &&
        (message.parts ?? []).some((part) => part.type === "text" && !part.synthetic),
    )
    .at(-1);
  const system = lastUiUserMessage?.info.system;
  if (!system?.includes(ZH_SESSION_MARKER)) return undefined;
  return system.split(/\n\n+/).find((section) => section.includes(ZH_SESSION_MARKER));
}

/**
 * 确认当前会话是英文会话：API 查询成功且最后一条 UI 消息的 system 不含中文标记。
 * API 故障 / 无 client / 无 UI 消息 → 返回 false（默认中文）。
 */
export async function isEnglishSession(
  client: SessionMessagesClient,
  sessionID: string,
): Promise<boolean> {
  try {
    const result = await client.session.messages({ sessionID });
    const lastUiUserMessage = (result.data ?? [])
      .filter(
        (message) =>
          message.info.role === "user" &&
          (message.parts ?? []).some((part) => part.type === "text" && !part.synthetic),
      )
      .at(-1);
    if (!lastUiUserMessage) return false;
    const system = lastUiUserMessage.info.system;
    // 有 system 且不含中文标记 → 英文会话
    return system !== undefined && !system.includes(ZH_SESSION_MARKER);
  } catch {
    // fail-open：API 故障默认中文。
    return false;
  }
}
