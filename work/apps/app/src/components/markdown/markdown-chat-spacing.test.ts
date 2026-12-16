import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const markdownSource = readFileSync(new URL("./markdown.tsx", import.meta.url), "utf8");
const sessionSurfaceSource = readFileSync(
  new URL("../../react-app/domains/session/surface/session-surface.tsx", import.meta.url),
  "utf8",
);
const indexCss = readFileSync(new URL("../../app/index.css", import.meta.url), "utf8");
const messageListSource = readFileSync(
  new URL("../chat/message-list.tsx", import.meta.url),
  "utf8",
);
const segmentSource = readFileSync(
  new URL("../chat/message-segment.tsx", import.meta.url),
  "utf8",
);

describe("会话输出间距", () => {
  it("一级、二级标题和正文按字号与段距渲染", () => {
    expect(markdownSource).toContain(
      'depth === 1 && "mt-[32px] mb-[24px] text-[24px] leading-[32px]"',
    );
    expect(markdownSource).toContain(
      'depth === 2 && "mt-[24px] mb-[16px] text-[20px] leading-[28px]"',
    );
    expect(markdownSource).toContain(
      'depth >= 3 && "my-[16px] text-[16px] leading-[24px]"',
    );
    expect(markdownSource).toContain(
      '"my-[16px] text-[16px] leading-[24px] first:mt-0 last:mb-0"',
    );
  });

  it("表格与产物列表使用 16px 间距", () => {
    expect(markdownSource).toContain(
      '"w-full border-collapse bg-white text-[16px] leading-[24px] dark:bg-[#2F3034]"',
    );
    expect(markdownSource).toContain('class="my-[16px] overflow-hidden rounded-[8px]');
    expect(messageListSource).toContain('className="w-full space-y-[16px] rounded-lg');
    expect(messageListSource).toContain('className="flex flex-col gap-[16px]"');
    expect(segmentSource).toContain('className="w-full space-y-[16px]"');
  });

  it("深色表格行内代码与单元格同底", () => {
    expect(markdownSource.match(/dark:\[&_code\]:bg-transparent/g)?.length).toBe(4);
  });

  it("右侧预览表格深色背景统一为 composer-shell（#2F3034）", () => {
    expect(markdownSource).toContain(
      '"my-4 w-full border-collapse dark:bg-[var(--mw-composer-shell)]"',
    );
    expect(markdownSource).toContain(
      "dark:border-dls-border dark:bg-[var(--mw-composer-shell)] dark:text-dls-text",
    );
    expect(markdownSource).toContain(
      "dark:border-dls-border dark:bg-[var(--mw-composer-shell)] dark:text-dls-secondary",
    );
    expect(markdownSource).not.toContain(
      "dark:border-dls-border dark:bg-dls-hover dark:text-dls-text",
    );
  });

  it("会话内容使用 PingFang SC", () => {
    expect(sessionSurfaceSource).toContain(
      'className="flex h-full min-h-0 flex-col [font-family:var(--mw-font-family-cn)]"',
    );
    expect(indexCss).toContain(".markdown-content:not(.markdown-content--preview)");
    expect(indexCss).toContain("font-family: var(--mw-font-family-cn);");
  });
});
