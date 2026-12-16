/** @jsxImportSource react */
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { HTMLPreview } from "../src/react-app/domains/session/artifacts/preview";

/**
 * 三种 HTML 承载的 sandbox **有意不同**，这个差异极易被后人「顺手统一」而引入回归，
 * 故单独锁住。判据见 preview.tsx 的注释与 docs/designs/html-preview-http-server.md §7：
 *
 * · text(srcDoc) / binary(blob URL) —— opaque origin，**不得**给
 *   allow-same-origin：Electron 里本地 file:// 与 App 外壳同源，给了就能拿到父窗口、
 *   劫持顶层导航（ebca73eec 修的正是这个）。
 * · workspace(loopback HTTP) —— 独立 origin，**必须**给 allow-same-origin：否则预览页
 *   仍是 opaque origin，localStorage 抛错、AI 生成页面的脚本整段中断，等于白改。
 *
 * 三者都不得出现 allow-top-navigation / allow-popups。
 */
const render = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);

describe("HTML 预览承载的 sandbox 不变量", () => {
  it("srcDoc（URL 交付物）：opaque origin，不给 allow-same-origin", () => {
    const html = render(<HTMLPreview type="text" title="a.html" content="<p>x</p>" />);
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain("srcDoc");
  });

  it("二进制 HTML 资源（blob URL）：同样不给 allow-same-origin", () => {
    const html = render(<HTMLPreview type="binary" title="b.html" url="blob:http://localhost/preview" />);
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
  });

  it("工作区（loopback HTTP）：必须给 allow-same-origin，且走 src 而非 srcDoc", () => {
    const url = "http://127.0.0.1:51763/aabbccddeeff00112233445566778899/index.html";
    const html = render(<HTMLPreview type="workspace" title="index.html" url={url} />);
    expect(html).toContain('sandbox="allow-scripts allow-same-origin"');
    expect(html).toContain(`src="${url}"`);
    expect(html).not.toContain("srcDoc");
  });

  it("三种承载都不得放开顶层导航与弹窗", () => {
    const all = [
      render(<HTMLPreview type="text" title="a" content="x" />),
      render(<HTMLPreview type="binary" title="b" url="blob:http://localhost/preview" />),
      render(<HTMLPreview type="workspace" title="c" url="http://127.0.0.1:1/h/i.html" />),
    ].join("\n");
    expect(all).not.toContain("allow-top-navigation");
    expect(all).not.toContain("allow-popups");
    expect(all).not.toContain("allow-modals");
  });
});
