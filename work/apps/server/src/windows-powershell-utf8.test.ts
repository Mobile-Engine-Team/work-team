import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  normalizeWindowsWrapperArch,
  resolveManagedBashWrapper,
  resolveWindowsPowershellUtf8Wrapper,
} from "./windows-powershell-utf8.js";

describe("windows-powershell-utf8", () => {
  test("normalizeWindowsWrapperArch maps node arch names", () => {
    expect(normalizeWindowsWrapperArch("arm64")).toBe("arm64");
    expect(normalizeWindowsWrapperArch("x64")).toBe("x64");
    expect(normalizeWindowsWrapperArch("ia32")).toBe("x64");
  });

  test("returns null on non-Windows platforms", () => {
    expect(
      resolveWindowsPowershellUtf8Wrapper({}, { platform: "darwin", arch: "arm64" }),
    ).toBeNull();
  });

  test("prefers MOBILEWORK_POWERSHELL_UTF8_WRAPPER when the file exists", () => {
    const root = mkdtempSync(join(tmpdir(), "mw-ps-utf8-"));
    const wrapper = join(root, "powershell.exe");
    writeFileSync(wrapper, "stub");
    expect(
      resolveWindowsPowershellUtf8Wrapper(
        { MOBILEWORK_POWERSHELL_UTF8_WRAPPER: wrapper },
        { platform: "win32", arch: "x64", resourcesPath: null, desktopResourcesDir: null },
      ),
    ).toBe(wrapper);
  });

  test("resolves packaged resourcesPath layout", () => {
    const root = mkdtempSync(join(tmpdir(), "mw-ps-utf8-res-"));
    const wrapperDir = join(root, "shell-wrappers", "win32", "x64");
    mkdirSync(wrapperDir, { recursive: true });
    const wrapper = join(wrapperDir, "powershell.exe");
    writeFileSync(wrapper, "stub");
    expect(
      resolveWindowsPowershellUtf8Wrapper(
        {},
        {
          platform: "win32",
          arch: "x64",
          resourcesPath: root,
          desktopResourcesDir: null,
        },
      ),
    ).toBe(wrapper);
  });
});

describe("resolveManagedBashWrapper", () => {
  test("Windows 上一律不返回 —— 那边走 pwsh -NoProfile，本就不读 profile", () => {
    const root = mkdtempSync(join(tmpdir(), "mw-bash-win-"));
    const wrapper = join(root, "bash");
    writeFileSync(wrapper, "stub");
    expect(
      resolveManagedBashWrapper({ MOBILEWORK_BASH_WRAPPER: wrapper }, { platform: "win32" }),
    ).toBeNull();
  });

  test("桌面端传下 wrapper 且文件存在时返回它", () => {
    const root = mkdtempSync(join(tmpdir(), "mw-bash-"));
    const wrapper = join(root, "bash");
    writeFileSync(wrapper, "stub");
    expect(
      resolveManagedBashWrapper({ MOBILEWORK_BASH_WRAPPER: wrapper }, { platform: "linux" }),
    ).toBe(wrapper);
  });

  test("纯 server 模式（桌面端没跑、无该变量）返回 null，行为与改动前一致", () => {
    expect(resolveManagedBashWrapper({}, { platform: "linux" })).toBeNull();
  });

  test("变量指向的文件不存在时返回 null，不把坏路径 pin 进 shell 配置", () => {
    expect(
      resolveManagedBashWrapper(
        { MOBILEWORK_BASH_WRAPPER: join(tmpdir(), "mw-does-not-exist", "bash") },
        { platform: "linux" },
      ),
    ).toBeNull();
  });
});
