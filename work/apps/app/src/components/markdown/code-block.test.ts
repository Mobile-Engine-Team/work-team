import { describe, expect, it } from "bun:test";

import {
  buildCodeBlockHtml,
  CODE_BLOCK_MAX_HEIGHT,
  resolveLanguageLabel,
  type CodeBlockLabels,
} from "./code-block";

/**
 * code-block.ts 渲染契约测试：语言标签解析、HTML 结构、chat/preview
 * 双 variant 样式分支、collapsed 初始状态。buildCodeBlockHtml 是纯字符串
 * 拼装，不需要 DOM。
 */

const LABELS: CodeBlockLabels = {
  copy: "复制",
  copied: "已复制",
  expand: "展开",
  collapse: "收起",
  code: "代码",
};

function build(opts?: Partial<Parameters<typeof buildCodeBlockHtml>[0]>): string {
  return buildCodeBlockHtml({
    lang: "ts",
    labels: LABELS,
    innerHtml: "<pre><code>const a = 1</code></pre>",
    borderClass: "border-[var(--mw-gray-7)]",
    ...opts,
  });
}

describe("resolveLanguageLabel", () => {
  it("已知语言映射为友好名（大小写不敏感）", () => {
    expect(resolveLanguageLabel("ts", LABELS.code)).toBe("TypeScript");
    expect(resolveLanguageLabel("TypeScript", LABELS.code)).toBe("TypeScript");
    expect(resolveLanguageLabel("py", LABELS.code)).toBe("Python");
  });

  it("未知语言回退为原始首 token；空值回退 fallback", () => {
    expect(resolveLanguageLabel("brainfuck", LABELS.code)).toBe("brainfuck");
    expect(resolveLanguageLabel("ts extra-words", LABELS.code)).toBe("TypeScript");
    expect(resolveLanguageLabel(undefined, LABELS.code)).toBe("代码");
    expect(resolveLanguageLabel("   ", LABELS.code)).toBe("代码");
  });
});

describe("buildCodeBlockHtml 通用结构", () => {
  it("包含容器 / 头部语言标签 / 复制与折叠按钮 / 限高正文", () => {
    const html = build();
    expect(html).toContain('data-mw-codeblock="expanded"');
    expect(html).toContain(">TypeScript</span>");
    expect(html).toContain('data-mw-code-copy=""');
    expect(html).toContain('data-mw-code-copy-done="已复制"');
    expect(html).toContain('data-mw-code-toggle=""');
    expect(html).toContain('data-mw-code-toggle-expand="展开"');
    expect(html).toContain('data-mw-code-toggle-collapse="收起"');
    expect(html).toContain('data-mw-code-body=""');
    expect(html).toContain(`max-height: ${CODE_BLOCK_MAX_HEIGHT}px`);
    expect(html).toContain("<pre><code>const a = 1</code></pre>");
  });

  it("语言标签与按钮文案做 HTML 转义", () => {
    const html = build({
      lang: '"><img src=x>',
      labels: { ...LABELS, copy: "<复制>", copied: 'done`"on' },
    });
    expect(html).not.toContain("<img");
    // 语言标签只取首 token（空白截断）后再转义。
    expect(html).toContain("&quot;&gt;&lt;img</span>");
    expect(html).toContain("&lt;复制&gt;</span>");
    expect(html).toContain('data-mw-code-copy-done="done&#96;&quot;on"');
  });
});

describe("buildCodeBlockHtml variant 分支", () => {
  it("默认（缺省 variant）为 chat：8px 圆角白底描边 + 深色模式深底变体", () => {
    const html = build();
    // 浅色：容器白底 + 8px 圆角、头部分割线 Gray8（#EFF3F8），
    // 对齐 MasterGo 699:42508 浅色 code 容器。
    expect(html).toContain("rounded-[8px] border border-[var(--mw-gray-7)] bg-white");
    expect(html).toContain("border-b border-[var(--mw-gray-8)] bg-[var(--mw-gray-10)]");
    expect(html).toContain("text-[11px] font-medium text-muted-foreground");
    expect(html).toContain("[&>pre]:text-xs [&>pre]:leading-6");
    // 深色模式（MasterGo 699:29728）：#2F3034 深底、#383C40 分隔线、
    // Gray4 语言标签/按钮；shiki 暗色 token 经 --shiki-dark 切换，
    // 切换规则在 index.css（.dark [data-mw-codeblock] .shiki span）。
    expect(html).toContain("dark:border-transparent dark:bg-[var(--mw-composer-shell)]");
    expect(html).toContain("dark:border-[var(--mw-codeblock-border)] dark:bg-transparent");
    expect(html).toContain("text-muted-foreground dark:text-[var(--mw-text-muted-dark)]");
    expect(html).toContain("dark:hover:bg-white/10 dark:hover:text-white");
  });

  it('显式 variant: "chat" 与缺省一致', () => {
    expect(build({ variant: "chat" })).toBe(build());
  });

  it('variant: "preview"：8px 圆角、浅灰底、深色 #2F3034、无 borderClass、14px 正文', () => {
    const html = build({ variant: "preview" });
    expect(html).toContain("rounded-[8px] bg-[var(--mw-gray-10)] dark:bg-[#2f3034]");
    expect(html).toContain("border-b border-[var(--mw-gray-8)] px-4 py-1.5 dark:border-[var(--mw-codeblock-border)]");
    expect(html).toContain("text-[12px] font-medium text-[var(--mw-gray-4)] dark:text-[var(--mw-text-muted-dark)]");
    expect(html).toContain("[&>pre]:text-sm [&>pre]:leading-[22px]");
    expect(html).toContain("dark:[&>pre]:text-dls-text");
    // preview 不消费调用方的 borderClass，也不出现 chat 的描边容器类。
    expect(html).not.toContain("border-dls-border/70");
    expect(html).not.toContain("rounded-[18px]");
  });
});

describe("buildCodeBlockHtml collapsed 初始状态", () => {
  it("collapsed: true：容器标记 collapsed、正文隐藏、图标/文案为展开态", () => {
    const html = build({ collapsed: true });
    expect(html).toContain('data-mw-codeblock="collapsed"');
    expect(html).toContain('style="display:none; max-height:');
    expect(html).toContain('data-mw-code-toggle-icon-up="" style="display:none"');
    expect(html).toContain('data-mw-code-toggle-icon-down="" style="display:inline-flex"');
    // 折叠时按钮文案为「展开」。
    expect(html).toContain('data-mw-code-toggle-text="">展开</span>');
  });

  it("collapsed: false（默认）：容器标记 expanded、正文可见、图标/文案为收起态", () => {
    const html = build();
    expect(html).toContain('data-mw-codeblock="expanded"');
    expect(html).toContain('style="max-height:');
    expect(html).toContain('data-mw-code-toggle-icon-up="" style="display:inline-flex"');
    expect(html).toContain('data-mw-code-toggle-icon-down="" style="display:none"');
    expect(html).toContain('data-mw-code-toggle-text="">收起</span>');
  });
});
