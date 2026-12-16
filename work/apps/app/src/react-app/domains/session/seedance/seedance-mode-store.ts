import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/**
 * Tracks which sessions are in "Seedance video mode" — i.e. summoned from the
 * Seedance AI 短剧 expert. While a session is in video mode, the composer's send
 * is diverted to the A2A flow (seedance-driver) instead of the opencode engine.
 * In-memory, keyed by sessionId; cleared when the lead agent is cleared.
 */
const videoSessions = new Map<string, { params: SeedanceModeParams }>();

export type SeedanceModeParams = {
  ratio: string;
  duration: number;
  style: string;
  resolution: string;
};

const listeners = new Set<() => void>();
function notify(): void {
  for (const l of listeners) l();
}

export function activateSeedanceMode(sessionId: string, params: SeedanceModeParams): void {
  if (!sessionId) return;
  videoSessions.set(sessionId, { params });
  notify();
}

export function isSeedanceVideoModeActive(sessionId: string): boolean {
  return videoSessions.has(sessionId);
}

export function getSeedanceModeParams(sessionId: string): SeedanceModeParams | null {
  return videoSessions.get(sessionId)?.params ?? null;
}

export function clearSeedanceMode(sessionId: string): void {
  if (videoSessions.delete(sessionId)) notify();
}

/** Subscribe to mode changes (for UI that reflects active video sessions). */
export function subscribeSeedanceMode(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// --- Composer param overrides (set from the in-composer parameter panel) -----
// 按作用域（sessionId）键控：A 会话的面板选择不再污染 B 会话（此前模块级
// last-set-wins 全局共享）。首发新任务还没有 sessionId，写草稿作用域，
// 首次发送激活视频模式时并入该会话并清掉草稿作用域。
export const DRAFT_SEEDANCE_PANEL_SCOPE = "__seedance_draft__";

const panelParamsByScope = new Map<string, Partial<SeedanceModeParams>>();

export function setSeedancePanelParams(scope: string, params: Partial<SeedanceModeParams>): void {
  if (!scope) return;
  panelParamsByScope.set(scope, { ...panelParamsByScope.get(scope), ...params });
  notify();
}

export function getSeedancePanelParams(scope: string): Partial<SeedanceModeParams> | null {
  return panelParamsByScope.get(scope) ?? null;
}

export function clearSeedancePanelParams(scope: string): void {
  if (panelParamsByScope.delete(scope)) notify();
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  videoSessions.clear();
  panelParamsByScope.clear();
  notify();
});
