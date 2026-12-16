import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Resolve the Windows PowerShell UTF-8 wrapper shipped under
 * resources/shell-wrappers/win32/<arch>/powershell.exe.
 *
 * Keep the layout and env name in sync with
 * apps/server/src/windows-powershell-utf8.ts (server injects `shell` into
 * MOBILE_CODER_CONFIG_CONTENT; desktop prepends the wrapper dir to PATH).
 */
export function resolvePowershellUtf8WrapperPath(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return null;

  const fromEnv = String(options.env?.MOBILEWORK_POWERSHELL_UTF8_WRAPPER ?? process.env.MOBILEWORK_POWERSHELL_UTF8_WRAPPER ?? "").trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const arch = (options.arch ?? process.arch) === "arm64" ? "arm64" : "x64";
  const fileName = "powershell.exe";
  const candidates = [];

  for (const root of options.resourceRoots ?? []) {
    const trimmed = String(root ?? "").trim();
    if (!trimmed) continue;
    candidates.push(join(trimmed, "shell-wrappers", "win32", arch, fileName));
  }

  if (typeof process.resourcesPath === "string" && process.resourcesPath) {
    candidates.push(join(process.resourcesPath, "shell-wrappers", "win32", arch, fileName));
  }

  // Dev checkout: apps/desktop/resources/...
  const desktopResources = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "resources");
  candidates.push(join(desktopResources, "shell-wrappers", "win32", arch, fileName));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function powershellUtf8WrapperDir(wrapperPath = resolvePowershellUtf8WrapperPath()) {
  if (!wrapperPath) return null;
  return dirname(wrapperPath);
}
