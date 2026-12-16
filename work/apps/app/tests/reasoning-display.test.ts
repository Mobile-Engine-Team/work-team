import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DEFAULT_SHOW_THINKING } from "../src/react-app/kernel/local-provider";
import { DeepThinkCard } from "../src/components/chat/deep-think-card";

describe("reasoning display", () => {
  test("defaults reasoning visibility on", () => {
    expect(DEFAULT_SHOW_THINKING).toBe(true);
  });

  // 旧断言针对已删除的 SessionTranscript(surface/message-list)的
  // data-reasoning 标记;reasoning part 现由 DeepThinkCard(chat)渲染,默认 locale 为 zh。
  // 思考完成后收起正文(deep-think-card 的「running 展开 / finished 收起」交互),
  // 只留状态标题——历史消息不该被大段思考过程淹没。
  test("reasoning text collapses once thinking is done", () => {
    const html = renderToStaticMarkup(
      React.createElement(DeepThinkCard, {
        text: "We should inspect the settings preference first.",
        isStreaming: false,
      }),
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("深度思考");
    expect(html).not.toContain("We should inspect the settings preference first.");
  });

  test("streaming reasoning shows the in-progress labels", () => {
    const html = renderToStaticMarkup(
      React.createElement(DeepThinkCard, {
        text: "Still thinking…",
        isStreaming: true,
      }),
    );

    expect(html).toContain("深度思考");
    expect(html).toContain("Still thinking…");
    expect(html).toContain("max-h-[96px]");
    expect(html).toContain("mb-[16px]");
    expect(html).toContain("border-l border-[var(--mw-gray-7)]");
    expect(html).toContain("deep-think-body");
    expect(html).toContain("pl-4");
    expect(html).not.toContain("scrollbar-width");
    const css = readFileSync(new URL("../src/app/index.css", import.meta.url), "utf8");
    expect(css).toContain(".deep-think-body::-webkit-scrollbar {\n  width: 4px;");
    expect(css).toContain("background-color: var(--mw-gray-6);");
  });

  test("opens finished thinking at the top; streaming still sticks to bottom", () => {
    const source = readFileSync(
      new URL("../src/components/chat/deep-think-card.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("el.scrollTop = isStreaming ? el.scrollHeight : 0");
    expect(source).not.toContain(
      "scrollRef.current.scrollTop = scrollRef.current.scrollHeight",
    );
  });

  // 设计稿：常规灰态不显示箭头；收起 hover 显示 ↓，展开显示 ↑。
  test("chevron hidden until hover when collapsed; up when expanded", () => {
    const collapsed = renderToStaticMarkup(
      React.createElement(DeepThinkCard, {
        text: "done",
        isStreaming: false,
      }),
    );
    expect(collapsed).toContain("opacity-0");
    expect(collapsed).toContain("group-hover:opacity-100");
    expect(collapsed).not.toContain("lucide-chevron-up");

    const expanded = renderToStaticMarkup(
      React.createElement(DeepThinkCard, {
        text: "streaming",
        isStreaming: true,
      }),
    );
    expect(expanded).toContain("lucide-chevron-up");
    expect(expanded).toContain('aria-expanded="true"');
  });

  test("tools collapse toggle matches the same chevron hover/expand rules", () => {
    const source = readFileSync(
      new URL("../src/components/chat/message-list.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("function ToolsCollapseToggle");
    expect(source).toContain(
      'ChevronDown className="size-4 shrink-0 text-[var(--mw-gray-4)] opacity-0 transition-opacity group-hover:opacity-100"',
    );
    expect(source).toContain(
      'ChevronUp className="size-4 shrink-0 text-[var(--mw-gray-4)] opacity-100"',
    );
  });
});
