import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const surfaceSource = readFileSync(resolve(import.meta.dir, "./session-surface.tsx"), "utf8");
const messageListSource = readFileSync(
  resolve(import.meta.dir, "../../../../components/chat/message-list.tsx"),
  "utf8",
);

describe("session output column matches 容器 119023", () => {
  test("closed right rail keeps 160px inset and an 862 cap", () => {
    expect(surfaceSource).toContain('const SESSION_COLUMN_INSET_CLOSED = "px-[160px]"');
    expect(surfaceSource).toContain('const SESSION_COLUMN_FRAME_CLOSED = "mx-auto w-full max-w-[862px]"');
    expect(surfaceSource).toContain('const SESSION_PILLS_FRAME_CLOSED = "relative mx-auto max-w-[862px]"');
    expect(surfaceSource).toContain("props.sidePanelOpen ? SESSION_COLUMN_INSET_OPEN : SESSION_COLUMN_INSET_CLOSED");
    expect(surfaceSource).toContain("flushGutter");
    expect(surfaceSource).not.toContain("max-w-[1038px]");
    expect(surfaceSource).not.toContain("pl-[10px]");
    // 862 仍在消息滚动内；仅消息区用 scrollbar-gutter，不挪滚动条位置。
    expect(surfaceSource).toContain("SESSION_SCROLLBAR_GUTTER_ALIGN");
    expect(surfaceSource).toContain("[scrollbar-gutter:stable]");
    expect(surfaceSource).toContain(
      "overscroll-y-contain ${SESSION_SCROLLBAR_GUTTER_ALIGN} ${columnInsetClass}",
    );
    // 会话框外包不得套 overflow 滚动盒，否则工具栏向上浮层（专家等）上沿被裁。
    expect(surfaceSource).not.toContain(
      "`${SESSION_SCROLLBAR_GUTTER_ALIGN} ${columnInsetClass}`",
    );
    expect(surfaceSource).not.toContain(
      "`relative ${SESSION_SCROLLBAR_GUTTER_ALIGN} ${columnInsetClass}`",
    );
    expect(surfaceSource).toContain('className={`relative ${columnInsetClass}`}');
  });

  test("open right rail uses 24px inset and keeps the 862 cap", () => {
    expect(surfaceSource).toContain('const SESSION_COLUMN_INSET_OPEN = "px-[24px]"');
    expect(surfaceSource).toContain('const SESSION_COLUMN_FRAME_OPEN = "mx-auto w-full max-w-[862px]"');
    expect(surfaceSource).toContain("props.sidePanelOpen ? SESSION_COLUMN_FRAME_OPEN : SESSION_COLUMN_FRAME_CLOSED");
  });

  test("assistant avatar is the 28px circle next to the 16/24 name", () => {
    expect(messageListSource).toContain('className="flex shrink-0 items-center gap-3"');
    expect(messageListSource).toContain(
      'className="size-7 shrink-0 rounded-full bg-[var(--mw-home-page)] object-cover"',
    );
    expect(messageListSource).toContain(
      'className="max-w-[270px] truncate text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]"',
    );
  });

  test("一键上报浮层深色底跟下拉面板", () => {
    expect(messageListSource).toContain(
      'className="w-auto min-w-0 rounded-[4px] bg-[var(--mw-dropdown-surface)] px-2 py-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] ring-0"',
    );
    expect(messageListSource).not.toContain('rounded-[4px] bg-white px-2 py-3');
    expect(messageListSource).toContain('fill="currentColor"');
  });
});
