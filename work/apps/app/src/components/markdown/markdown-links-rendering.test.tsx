/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const dom = new Window();
dom.document.write("<!doctype html><html><head></head><body></body></html>");
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;
let MarkdownBlock: typeof import("./markdown").MarkdownBlock;
let root: Root;

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, NodeFilter: dom.NodeFilter,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ MarkdownBlock } = await import("./markdown"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

afterAll(() => {
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const typographies: Array<"chat" | "preview"> = ["chat", "preview"];
for (const typography of typographies) {
  it(`${typography} 流式、最终代码高亮和历史重渲染使用相同链接边界`, async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const htmlMode = typography === "chat" ? "sanitize" : "drop";
    const render = async (text: string, streaming: boolean) => {
      await act(async () => root.render(
        <MarkdownBlock text={text} streaming={streaming} typography={typography} htmlMode={htmlMode} imagePreview={false} />,
      ));
    };

    for (const suffix of ["", "，", "，窗口", "，窗口 **已就绪**"]) {
      await render(`已打开 https://example.com${suffix}`, true);
      expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
      expect(host.querySelector("a")?.textContent).toBe("https://example.com");
      expect(host.textContent).toContain(`已打开 https://example.com${suffix.replaceAll("**", "")}`);
    }

    const source = "已打开 https://example.com，窗口 **已就绪**\n\n```js\nconst value = 1;\n```";
    await render(source, false);
    // 等真实高亮异步产物进入 DOM，避免只测到同步的临时 HTML。
    const deadline = Date.now() + 3000;
    while (!host.querySelector("pre.shiki") && Date.now() < deadline) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    }
    expect(host.querySelector("pre.shiki")).not.toBeNull();
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(host.querySelector("strong")?.textContent).toBe("已就绪");

    await render("[显式链接](https://example.com/章节（一）?q=你好，世界)；[危险](javascript:alert(1))", false);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com/章节（一）?q=你好，世界");
    expect(host.querySelectorAll("a")[1]?.getAttribute("href")).toBe(typography === "chat" ? "#" : "#section");
    await render(source, false);
    expect(host.querySelector("a")?.textContent).toBe("https://example.com");
  });
}
