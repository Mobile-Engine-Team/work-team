/**
 * MobileWork renderer feature flags (build-time `VITE_*` env toggles).
 *
 * Originally the mock-UI flag module; also hosts general renderer switches
 * (auto-reload, knowledge center). Same idiom as
 * `VITE_MOBILEWORK_BILLING_ENABLED` (see settings/mobilework/sections.ts).
 */

/**
 * Feature flag for prototype/demo "mock" UI.
 *
 * A number of MobileWork screens were landed mock-first (hardcoded sample data,
 * placeholder cards, demo-only buttons) with no real backend yet. These are
 * hidden by default and only shown when `VITE_MOBILEWORK_MOCK_ENABLED=1` (e.g. for
 * design demos / prototype walkthroughs).
 *
 * Default (env unset / "0") → mock content is NOT rendered.
 * Gate any mock block with `isMockUiEnabled() && (...)` or `{isMockUiEnabled() ? … : null}`.
 */
export function isMockUiEnabled(): boolean {
  return String(import.meta.env.VITE_MOBILEWORK_MOCK_ENABLED ?? "0").trim() === "1";
}

/**
 * Auto-reload the workspace engine instead of prompting the user with the
 * "需要重新加载 / Reload required" toast.
 *
 * MCP/plugin/opencode.json changes only
 * take effect after a `/instance/dispose` reload. Historically the user had to
 * click "立即重新加载". When enabled (default), the reload coordinator instead
 * auto-triggers the reload once the workspace is idle (no active session), so
 * changes apply without a manual click. On failure it falls back to showing the
 * toast so a change is never silently dropped. Set
 * `VITE_MOBILEWORK_AUTO_RELOAD=0` to restore the manual prompt.
 *
 * Default (env unset / anything but "0") → auto-reload.
 */
export function isAutoReloadEnabled(): boolean {
  return String(import.meta.env.VITE_MOBILEWORK_AUTO_RELOAD ?? "1").trim() !== "0";
}

/**
 * Show/hide the 知识中心 (knowledge center) UI entries.
 *
 * Gates all renderer entries: the primary-nav「知识库」icon rail entry, the
 * session sidebar「知识中心」function entry (ModuleFunctionNav), the composer
 * toolbar「知识库」picker, and the /knowledge route (redirects to
 * /session when hidden). Engine-side session usage is NOT affected: the
 * wiki-query / llmwiki-ingest preset skills stay installed and the model can
 * still query local wiki vaults in a session.
 *
 * Default (env unset / anything but "0") → entries shown. Set
 * `VITE_MOBILEWORK_KNOWLEDGE_ENABLED=0` to hide them.
 */

/**
 * 硬关闭开关：为 true 时无条件隐藏知识中心全部入口，忽略
 * `VITE_MOBILEWORK_KNOWLEDGE_ENABLED`（各 `.env.*` 已置 0，但历史构建产物、
 * 本地 `.env.*.local` 覆盖仍可能把值烤成 1）。要恢复入口把它改回 false。
 */
const KNOWLEDGE_CENTER_FORCE_HIDDEN = true;

export function isKnowledgeCenterEnabled(): boolean {
  if (KNOWLEDGE_CENTER_FORCE_HIDDEN) return false;
  return String(import.meta.env.VITE_MOBILEWORK_KNOWLEDGE_ENABLED ?? "1").trim() !== "0";
}

/**
 * Show/hide the「灵犀知识库」section in the composer knowledge picker.
 * The main process still decides whether Lingxi is configured (LINGXI_* env).
 *
 * Default (env unset / anything but "0") → shown. Set
 * `VITE_MOBILEWORK_LINGXI_KB_ENABLED=0` to hide it.
 */
export function isLingxiKbEnabled(): boolean {
  return String(import.meta.env.VITE_MOBILEWORK_LINGXI_KB_ENABLED ?? "1").trim() !== "0";
}

/**
 * 会话异常卡「检测网络」入口开关（SRS v1.1 4.2.7 的检测弹窗）。
 *
 * 置 0 的包不再提供这个入口：异常卡片的动作目录在构建展示记录时裁掉 `network-check`
 * （主按钮顺延到目录里的下一个动作），会话面板也不渲染检测弹窗。卡片与其余动作不受影响；
 * 重试阈值处的自动网络探测（`officeNetworkCheck` / `internetNetworkCheck`）是另一条链路，
 * 不归这个开关管。
 *
 * Default (env unset / anything but "0") → 入口显示。打包需要屏蔽时在
 * `.env.<env>` 里设 `VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED=0`。
 */
export function isNetworkDiagnosticsEnabled(): boolean {
  return String(import.meta.env.VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED ?? "1").trim() !== "0";
}

/**
 * 意见反馈（门户客服工单）入口开关。
 *
 * 本期云端能力不上线：设置页的「意见反馈」行、会话异常卡的「提交反馈」按钮、
 * 沙箱异常卡的「提交反馈」按钮统一由本开关控制。入口代码保留，恢复时把
 * `FEEDBACK_ENTRY_FORCE_HIDDEN` 改回 false；整体下线时连同
 * `portal-links.openHelpFeedback` 一并清理。
 *
 * 注意：只关「提交反馈」这一条门户工单链路；「一键上报」（意见箱上传）是
 * 另一个能力，不受本开关影响。
 */
const FEEDBACK_ENTRY_FORCE_HIDDEN = true;

export function isHelpFeedbackEntryEnabled(): boolean {
  return !FEEDBACK_ENTRY_FORCE_HIDDEN;
}
