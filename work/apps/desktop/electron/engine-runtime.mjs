import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// 打包后的宿主文件名。serve.ts 用它识别编译产物，managed-opencode.ts 用它决定直接启动而不是 bun。
export const MOBILE_CODER_HOST_BINARY = `mobile-coder-host${process.platform === "win32" ? ".exe" : ""}`;

export function isCompiledMobileCoderHost(entry) {
  const name = String(entry ?? "").split(/[\\/]/).pop();
  return name === "mobile-coder-host" || name === "mobile-coder-host.exe";
}

// 引擎选择来自随构建交付的常量；缺少已选资源必须报错，不能静默换回另一引擎。
export function resolveEngineRuntime({ desktopRoot, resourcesPath, packaged, env = process.env }) {
  const candidates = packaged
    ? [path.join(resourcesPath, "server", "dist", "constants.json"), path.join(desktopRoot, "server", "dist", "constants.json")]
    : [path.resolve(desktopRoot, "../../constants.json")];
  const constantsPath = candidates.find(existsSync);
  if (packaged && !constantsPath) throw new Error("安装资源缺少引擎配置 constants.json");
  const constants = constantsPath ? JSON.parse(readFileSync(constantsPath, "utf8")) : {};
  const explicitEntry = env.MOBILEWORK_MC_SDK_ENTRY?.trim() || undefined;
  const provider = "mobile-coder";
  const entry = explicitEntry ?? (packaged
    ? path.join(resourcesPath, "mobile-coder-runtime", MOBILE_CODER_HOST_BINARY)
    : path.resolve(desktopRoot, "../../vendor/mobile-coder-runtime/serve.ts"));
  if (!path.isAbsolute(entry) || !existsSync(entry)) {
    if (!packaged) return { provider, entry: null };
    throw new Error(`引擎运行入口不存在：${entry}`);
  }
  return { provider, entry };
}
