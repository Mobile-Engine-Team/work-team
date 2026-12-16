const AVATAR_COUNT = 22;

/** Resolved through Vite BASE_URL for packaged Electron (file://) and web. */
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/** Cycle through /sub_agent_img/avatar-N.jpg by list index (same as workbench cards). */
export function subagentAvatar(index: number): string {
  return `${ASSET_BASE}sub_agent_img/avatar-${(index % AVATAR_COUNT) + 1}.jpg`;
}
