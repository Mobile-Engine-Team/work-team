/**
 * 覆盖安装（升级）时旧版本仍在运行的识别逻辑。
 *
 * 背景：三个平台的安装器都不保证把旧进程收干净 —— macOS 是 dmg 拖拽覆盖 .app、
 * Linux 是 dpkg/rpm 就地换 /opt 下的文件，两者都没有「先停旧实例」这道工序，
 * electron-builder 也不为 dmg / deb / rpm 暴露 pre-install 钩子；Windows NSIS 的
 * `_CHECK_APP_RUNNING` 只 taskkill `MobileWork.exe`。于是用户装完点图标启动新版本
 * 时，单实例锁还被旧进程持着，新进程 `app.quit()` 自杀、旧窗口被抬到前台 ——
 * 用户以为升级生效了，实际整个会话仍跑在旧代码 + 旧引擎上。
 *
 * 处理思路不是「让安装器去杀进程」（三平台三套、且 macOS/Linux 无处可挂），而是把
 * 判断下沉到唯一知道真相的地方：旧进程自己。新实例经 `requestSingleInstanceLock`
 * 的 additionalData 把自己的打包身份递过去，旧进程在 `second-instance` 里与自己
 * **启动时的快照**比对。
 *
 * 为什么必须是启动时快照：覆盖安装会就地换掉 build-info.json（macOS 更是整包
 * 替换 .app），旧进程此刻重读只会读到新包的内容，比对必然假阴性。
 */

/**
 * @typedef {{ buildIdentity?: string, productVersion?: string }} BuildSnapshot
 *   buildIdentity 优先取 build-info.json 的 buildId（含 shortSha，能识别同版本号
 *   重装），dev / 未 stamp 时回落 productVersion；productVersion 仅用于文案展示。
 */

/**
 * 判定第二实例是否来自「覆盖安装后的新版本」。
 *
 * 任一侧身份为空（dev 未 stamp、老版本不带 additionalData）时返回 null —— 宁可
 * 漏报也不误报：误报会给正常的「双击已运行的应用」弹出重启提示。
 *
 * @param {BuildSnapshot} running 本进程启动时的快照
 * @param {unknown} incoming 第二实例经 additionalData 递来的载荷（不可信，需归一）
 * @returns {{ runningVersion: string, incomingVersion: string } | null}
 */
export function detectUpgradedBuild(running, incoming) {
  const runningId = normalize(running?.buildIdentity);
  const incomingId = normalize(/** @type {BuildSnapshot | undefined} */ (incoming)?.buildIdentity);
  if (!runningId || !incomingId || runningId === incomingId) return null;
  return {
    runningVersion: normalize(running?.productVersion) || runningId,
    incomingVersion:
      normalize(/** @type {BuildSnapshot | undefined} */ (incoming)?.productVersion) || incomingId,
  };
}

function normalize(value) {
  return typeof value === "string" ? value.trim() : "";
}
