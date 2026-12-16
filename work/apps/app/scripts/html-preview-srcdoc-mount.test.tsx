/** @jsxImportSource react */
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { OpenworkServerClient } from "../src/app/lib/openwork-server";
import { renderArtifactContent } from "../src/react-app/domains/session/artifacts/remote-file-preview";

/**
 * HTML 预览的 srcDoc 必须一次成型——挂载后再更新它，那个沙箱 iframe 会停在
 * 「布局不运行」的状态（子文档 innerWidth/innerHeight 正常，但所有元素的
 * getBoundingClientRect() 恒为 0×0），整个预览区一片空白。
 *
 * 现象经 CDP 实测、A/B 各两轮复现（每轮整页重载后正常点开预览）：
 *   不注入门禁 → html 0×0 / body 0×0；注入后 → html 320×695 / body 320×695。
 *
 * renderToStaticMarkup 只跑首次渲染、不跑 effect，正好等价于「base 还没解析回来」
 * 那一帧，用来锁住「此时不得挂 iframe」这道门禁。
 *
 * 未覆盖：HtmlDoc 上那道 `key` 兜底（key 不体现在静态标记里，需真实 DOM reconcile
 * 才能观察）。实测它单独也能修好本问题，留作第二道防线。
 */
function client(overrides: Partial<OpenworkServerClient> = {}): OpenworkServerClient {
  return overrides as OpenworkServerClient;
}

function markup(node: React.ReactNode): string {
  return renderToStaticMarkup(<>{node}</>);
}

const HTML = "<html><head></head><body><h1>贪吃蛇</h1></body></html>";

describe("HTML 预览的 srcDoc 挂载时机", () => {
  it("工作区来源：base 解析回来之前不挂 iframe", () => {
    const html = markup(
      renderArtifactContent("html", { kind: "text", text: HTML }, {
        name: "index.html",
        workspaceSource: {
          client: client({ resolveWorkspaceFilePreviewBase: async () => ({ ok: true, path: "index.html", directory: "/w/s" }) }),
          workspaceId: "ws1",
          path: "index.html",
          sessionId: "ses1",
        },
      }),
    );
    // 挂了就晚了：base 解析回来后的那次 srcDoc 更新会让帧不再布局。
    expect(html).not.toContain("<iframe");
    expect(html).toContain("正在准备预览…");
  });

  it("无工作区来源：首帧直接挂 iframe，不空等", () => {
    const html = markup(
      renderArtifactContent("html", { kind: "text", text: HTML }, { name: "snake.html" }),
    );
    expect(html).toContain("<iframe");
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("正在准备预览…");
  });

  it("hints 已给 baseHref（URL 源）：不再向服务端解析，首帧就带 base 挂上", () => {
    const html = markup(
      renderArtifactContent("html", { kind: "text", text: HTML }, {
        name: "index.html",
        baseHref: "https://example.com/a/",
        // 同时给 workspaceSource：显式 baseHref 优先，不该退化成等待。
        workspaceSource: {
          client: client(),
          workspaceId: "ws1",
          path: "index.html",
        },
      }),
    );
    expect(html).toContain("<iframe");
    expect(html).toContain("&lt;base href=&quot;https://example.com/a/&quot;&gt;");
  });
});
