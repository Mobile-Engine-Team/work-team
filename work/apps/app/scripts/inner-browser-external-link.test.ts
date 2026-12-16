import { describe, expect, test } from "bun:test";

import {
  openExternalLinkFromSidePanel,
  sessionIdFromLocationHash,
} from "../src/react-app/shell/inner-browser-external-link";

describe("sessionIdFromLocationHash", () => {
  test("workspace 会话路由", () => {
    expect(sessionIdFromLocationHash("#/workspace/ws_bb315d68404e/session/ses_abc123")).toBe("ses_abc123");
  });

  test("全局会话路由", () => {
    expect(sessionIdFromLocationHash("#/session/ses_def456")).toBe("ses_def456");
  });

  test("带查询串与子路径时仍取会话 id", () => {
    expect(sessionIdFromLocationHash("#/workspace/ws_1/session/ses_1?foo=bar")).toBe("ses_1");
    expect(sessionIdFromLocationHash("#/workspace/ws_1/session/ses_1/extra")).toBe("ses_1");
  });

  test("非会话页面返回 null", () => {
    expect(sessionIdFromLocationHash("#/files")).toBeNull();
    expect(sessionIdFromLocationHash("#/knowledge")).toBeNull();
    expect(sessionIdFromLocationHash("#/workspace/ws_1/session")).toBeNull();
    expect(sessionIdFromLocationHash("#/workspace/ws_1/session/")).toBeNull();
    expect(sessionIdFromLocationHash("")).toBeNull();
  });

  test("非法转义返回 null 而不是抛错", () => {
    expect(sessionIdFromLocationHash("#/session/%E0%A4%A")).toBeNull();
  });
});

describe("openExternalLinkFromSidePanel", () => {
  const createDeps = () => {
    const openedInSideBrowser: Array<{ sessionId: string; url: string }> = [];
    const openedExternally: string[] = [];
    return {
      openedInSideBrowser,
      openedExternally,
      deps: {
        currentHash: "#/workspace/ws_1/session/ses_1",
        openUrl: async (sessionId: string, url: string) => {
          openedInSideBrowser.push({ sessionId, url });
          return { ok: true };
        },
        openExternal: (url: string) => {
          openedExternally.push(url);
        },
      },
    };
  };

  test("会话路由下的 http(s) 外链走侧栏内置浏览器", async () => {
    const { deps, openedInSideBrowser, openedExternally } = createDeps();
    const outcome = await openExternalLinkFromSidePanel("  https://example.com/a  ", deps);
    expect(outcome).toBe("side-browser");
    expect(openedInSideBrowser).toEqual([{ sessionId: "ses_1", url: "https://example.com/a" }]);
    expect(openedExternally).toEqual([]);
  });

  test("非会话页面没有可归属任务，退回系统浏览器", async () => {
    const { deps, openedInSideBrowser, openedExternally } = createDeps();
    deps.currentHash = "#/files";
    const outcome = await openExternalLinkFromSidePanel("https://example.com/a", deps);
    expect(outcome).toBe("system-browser");
    expect(openedInSideBrowser).toEqual([]);
    expect(openedExternally).toEqual(["https://example.com/a"]);
  });

  test("侧栏内置浏览器打开失败时退回系统浏览器", async () => {
    const { deps, openedExternally } = createDeps();
    deps.openUrl = async () => ({ ok: false });
    const outcome = await openExternalLinkFromSidePanel("https://example.com/b", deps);
    expect(outcome).toBe("system-browser");
    expect(openedExternally).toEqual(["https://example.com/b"]);
  });

  test("侧栏内置浏览器抛错时退回系统浏览器", async () => {
    const { deps, openedExternally } = createDeps();
    deps.openUrl = async () => {
      throw new Error("内部浏览器不可用");
    };
    const outcome = await openExternalLinkFromSidePanel("https://example.com/c", deps);
    expect(outcome).toBe("system-browser");
    expect(openedExternally).toEqual(["https://example.com/c"]);
  });

  test("空值与非 http(s) 协议一律忽略，不打开任何东西", async () => {
    const { deps, openedInSideBrowser, openedExternally } = createDeps();
    for (const url of [undefined, null, "", "   ", "mailto:a@example.com", "javascript:alert(1)", "file:///etc/passwd"]) {
      expect(await openExternalLinkFromSidePanel(url, deps)).toBe("ignored");
    }
    expect(openedInSideBrowser).toEqual([]);
    expect(openedExternally).toEqual([]);
  });
});
