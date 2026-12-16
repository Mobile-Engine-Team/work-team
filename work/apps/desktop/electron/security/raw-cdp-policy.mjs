export const RAW_CDP_SWITCHES = Object.freeze([
  "remote-allow-origins",
  "remote-debugging-address",
  "remote-debugging-pipe",
  "remote-debugging-port",
  "remote-debugging-socket-fd",
]);
const RAW_CDP_SWITCH_SET = new Set(RAW_CDP_SWITCHES);

/**
 * 解析原始 Electron CDP 端口(0 = 关闭)。
 *
 * 裸 CDP 暴露的是**有 Node 权限的主窗口**,任何本机进程连上即可执行任意代码,
 * 因此默认对打包版一律关闭。两条互斥的开启路径:
 *
 * 1. **开发路径**:未打包 + MOBILEWORK_DEV_MODE=1 + MOBILEWORK_UNSAFE_REMOTE_DEBUG=1;
 * 2. **诊断包路径**:打包时由 CI 参数 `enable_cdp` baked 进 build-info.json
 *    (`packagedCdpAllowed`)。仅用于需要远程诊断的特制包,**常规发布包不得开启**;
 *    即便 baked 允许,仍要求显式提供合法端口,不会因为 baked 就自动监听。
 */
export function resolveUnsafeRawCdpPort(options = {}) {
  const {
    isPackaged,
    isDevMode,
    unsafeRemoteDebugEnabled,
    portValue,
    packagedCdpAllowed,
  } = options;
  const devPathAllowed = isPackaged !== true && isDevMode === true && unsafeRemoteDebugEnabled === true;
  // 打包版只有在构建期显式 baked 允许时才放行(默认 false → 与原行为一致)。
  const packagedPathAllowed = isPackaged === true && packagedCdpAllowed === true;
  if (!devPathAllowed && !packagedPathAllowed) {
    return 0;
  }
  const rawPort = typeof portValue === "string" ? portValue.trim() : "";
  if (!/^\d+$/.test(rawPort)) return 0;
  const port = Number.parseInt(rawPort, 10);
  return Number.isSafeInteger(port) && port > 0 && port <= 65_535 ? port : 0;
}

export function isForbiddenRawCdpSwitch(switchName) {
  return typeof switchName === "string" && RAW_CDP_SWITCH_SET.has(switchName.toLowerCase());
}
