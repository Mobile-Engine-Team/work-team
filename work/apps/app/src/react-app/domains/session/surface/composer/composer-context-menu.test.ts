import { afterEach, describe, expect, test } from "bun:test";

import { installWindowMock, type MockHandle } from "@/test/helpers/mock-window";

import { probeClipboardHasContent } from "./composer-context-menu";

/**
 * 输入框右键「粘贴」可用态探测的回归用例：
 * 桌面 IPC 优先（Electron 渲染进程的 navigator.clipboard 读不到图片与文件）、
 * 桌面明确返回 false 时不得再回退 Web API、无桌面桥或 IPC 失败时回退
 * Web Clipboard API、权限拒绝按不可粘贴处理不抛错。
 */

let desktopHandle: MockHandle | null = null;
let navigatorHandle: MockHandle | null = null;

function installDesktopMock(
  invokeDesktop?: (command: string, ...args: unknown[]) => Promise<unknown>,
): void {
  desktopHandle = installWindowMock({
    __MOBILEWORK_ELECTRON__: invokeDesktop ? { invokeDesktop } : undefined,
  });
}

/** 安装带剪贴板的 navigator 替身（bun 的 navigator 没有 clipboard）。 */
function installNavigatorMock(clipboard: Record<string, unknown>): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: { clipboard },
  });
  navigatorHandle = {
    restore: () => {
      if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    },
  };
}

afterEach(() => {
  desktopHandle?.restore();
  navigatorHandle?.restore();
  desktopHandle = null;
  navigatorHandle = null;
});

describe("probeClipboardHasContent", () => {
  test("桌面剪贴板有内容：直接 true，不回退 Web API", async () => {
    let webReadCalled = false;
    installNavigatorMock({
      readText: () => {
        webReadCalled = true;
        return Promise.resolve("text");
      },
    });
    installDesktopMock(async () => true);
    expect(await probeClipboardHasContent()).toBe(true);
    expect(webReadCalled).toBe(false);
  });

  test("桌面剪贴板无内容：直接 false，不回退 Web API", async () => {
    let webReadCalled = false;
    installNavigatorMock({
      readText: () => {
        webReadCalled = true;
        return Promise.resolve("text");
      },
    });
    installDesktopMock(async () => false);
    expect(await probeClipboardHasContent()).toBe(false);
    expect(webReadCalled).toBe(false);
  });

  test("无桌面桥：回退 Web readText 命中文本 → true", async () => {
    installDesktopMock();
    installNavigatorMock({ readText: () => Promise.resolve("hello") });
    expect(await probeClipboardHasContent()).toBe(true);
  });

  test("无桌面桥：readText 为空但剪贴板含图片 → true", async () => {
    installDesktopMock();
    installNavigatorMock({
      readText: () => Promise.resolve(""),
      read: () => Promise.resolve([{ types: ["text/plain", "image/png"] }]),
    });
    expect(await probeClipboardHasContent()).toBe(true);
  });

  test("无桌面桥：readText 与图片均无内容 → false", async () => {
    installDesktopMock();
    installNavigatorMock({
      readText: () => Promise.resolve(""),
      read: () => Promise.resolve([{ types: ["text/plain"] }]),
    });
    expect(await probeClipboardHasContent()).toBe(false);
  });

  test("web 剪贴板权限拒绝：按不可粘贴处理，不抛错", async () => {
    installDesktopMock();
    installNavigatorMock({
      readText: () => Promise.reject(new DOMException("denied", "NotAllowedError")),
    });
    expect(await probeClipboardHasContent()).toBe(false);
  });

  test("桌面 IPC 失败：回退 Web readText", async () => {
    installDesktopMock(async () => {
      throw new Error("ipc boom");
    });
    installNavigatorMock({ readText: () => Promise.resolve("fallback") });
    expect(await probeClipboardHasContent()).toBe(true);
  });
});
