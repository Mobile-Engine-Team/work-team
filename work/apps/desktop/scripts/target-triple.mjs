/**
 * 构建目标三元组：显式 env 优先（CI 交叉构建），否则按宿主平台/架构推导。
 * @returns {string | null}
 */
export function resolveTargetTriple(env = process.env, platform = process.platform, arch = process.arch) {
  const envTarget = env.TAURI_ENV_TARGET_TRIPLE ?? env.CARGO_CFG_TARGET_TRIPLE ?? env.TARGET;
  if (envTarget) return envTarget;
  if (platform === "darwin") {
    return arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (platform === "linux") {
    return arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  if (platform === "win32") {
    return arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  return null;
}
