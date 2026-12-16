import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the MobileWork Windows PowerShell UTF-8 wrapper executable.
 *
 * OpenCode's bash tool spawns PowerShell with -NoProfile and UTF-8-decodes
 * stdout. On CP936 (Chinese Windows) that turns CJK into U+FFFD. The wrapper
 * (named powershell.exe / pwsh.exe) prefixes -Command with chcp/OutputEncoding
 * setup so captured output is real UTF-8.
 *
 * Returns null on non-Windows platforms or when the binary is missing.
 */
/**
 * 托管 bash wrapper 的绝对路径（由桌面端经 `MOBILEWORK_BASH_WRAPPER` 传入）。
 *
 * OpenCode 的 bash 分支跑 `bash -l -c` 并 source 用户 ~/.bashrc，用户的 dotfile 会把预置
 * sidecar 目录挤出 PATH 前列。bash 没有 zsh 的 ZDOTDIR 那样的重定向变量，只能把 shell
 * 指到托管 wrapper。生成逻辑与文件内容见
 * apps/desktop/electron/mobilework/shell-init.mjs —— 那里是唯一的生成方，本函数只做解析。
 *
 * 桌面端没跑（纯 server 模式、无 sidecar）时返回 null，行为与改动前一致。
 */
export function resolveManagedBashWrapper(
  env: NodeJS.ProcessEnv = process.env,
  options: { platform?: NodeJS.Platform } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return null;

  const wrapper = String(env.MOBILEWORK_BASH_WRAPPER ?? "").trim();
  if (!wrapper || !existsSync(wrapper)) return null;
  return wrapper;
}

export function resolveWindowsPowershellUtf8Wrapper(
  env: NodeJS.ProcessEnv = process.env,
  options: {
    platform?: NodeJS.Platform;
    arch?: string;
    resourcesPath?: string | null;
    desktopResourcesDir?: string | null;
  } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return null;

  const fromEnv = String(env.MOBILEWORK_POWERSHELL_UTF8_WRAPPER ?? "").trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const arch = normalizeWindowsWrapperArch(options.arch ?? process.arch);
  const fileName = "powershell.exe";
  const candidates: string[] = [];

  const resourcesPath =
    options.resourcesPath ??
    (typeof process.resourcesPath === "string" ? process.resourcesPath : null);
  if (resourcesPath) {
    candidates.push(join(resourcesPath, "shell-wrappers", "win32", arch, fileName));
  }

  const desktopResourcesDir =
    options.desktopResourcesDir ?? defaultDesktopResourcesDir();
  if (desktopResourcesDir) {
    candidates.push(join(desktopResourcesDir, "shell-wrappers", "win32", arch, fileName));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function normalizeWindowsWrapperArch(arch: string): "x64" | "arm64" {
  return arch === "arm64" ? "arm64" : "x64";
}

function defaultDesktopResourcesDir(): string | null {
  try {
    // apps/server/src → ../../desktop/resources
    const here = dirname(fileURLToPath(import.meta.url));
    return join(here, "..", "..", "desktop", "resources");
  } catch {
    return null;
  }
}
