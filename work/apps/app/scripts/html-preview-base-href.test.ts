import { describe, expect, it } from "bun:test";

import {
  injectBaseHref,
} from "../src/react-app/domains/session/artifacts/remote-file-preview";

/**
 * HTML 预览的 `<base href>` 注入。
 *
 * 为什么关键：HTML 预览走 `srcDoc` 内联渲染（刻意如此，为绕开对象存储的
 * Content-Disposition 导致 iframe 直接下载），而 srcDoc 文档没有有意义的 base URL
 * ——不注入 `<base>` 时 `./style.css` 这类相对引用一律加载失败（页面裸奔）。
 *
 * 这个纯函数是那条修复链的最后一环：目录由服务端 files/preview-base 解析、handle 由
 * 桌面预览 server 签发，最终都落到这里拼进 HTML。
 */
describe("injectBaseHref", () => {
  it("注入到 <head> 内的最前面", () => {
    const out = injectBaseHref("<html><head><title>t</title></head><body>x</body></html>", "mw://h/");
    expect(out).toBe('<html><head><base href="mw://h/"><title>t</title></head><body>x</body></html>');
  });

  it("没有 <head> 时补一个（保留 <html> 上的属性）", () => {
    const out = injectBaseHref('<html lang="zh"><body>x</body></html>', "mw://h/");
    expect(out).toBe('<html lang="zh"><head><base href="mw://h/"></head><body>x</body></html>');
  });

  it("片段（无 html/head）时前置", () => {
    expect(injectBaseHref("<div>x</div>", "mw://h/")).toBe('<base href="mw://h/"><div>x</div>');
  });

  it("已有 <base> 时不重复注入——尊重作者的显式声明", () => {
    const html = '<html><head><base href="https://example.com/"></head></html>';
    expect(injectBaseHref(html, "mw://h/")).toBe(html);
  });

  it("baseHref 为空时原样返回（非桌面端的退化路径）", () => {
    const html = "<html><head></head><body>x</body></html>";
    expect(injectBaseHref(html, "")).toBe(html);
  });

  it("保留 <head> 上的属性而不是替换整个标签", () => {
    const out = injectBaseHref('<head data-x="1">y</head>', "mw://h/");
    expect(out).toBe('<head data-x="1"><base href="mw://h/">y</head>');
  });

  it("大小写不敏感（HEAD / BASE）", () => {
    expect(injectBaseHref("<HTML><HEAD></HEAD></HTML>", "mw://h/")).toContain('<HEAD><base href="mw://h/">');
    const withBase = "<html><HEAD><BASE href='x'></HEAD></html>";
    expect(injectBaseHref(withBase, "mw://h/")).toBe(withBase);
  });
});
