import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getToolPickerHoverTip } from "./tool-picker.presentation";

const toolPickerSource = readFileSync(resolve(import.meta.dir, "./tool-picker.tsx"), "utf8");

describe("getToolPickerHoverTip", () => {
  test("标题用名称，描述去掉首尾空白", () => {
    expect(getToolPickerHoverTip({ name: "腾讯文档", description: " 在线文档协作 " })).toEqual({
      title: "腾讯文档",
      description: "在线文档协作",
    });
  });

  test("没有描述时只给标题", () => {
    expect(getToolPickerHoverTip({ name: "天眼查" })).toEqual({
      title: "天眼查",
      description: undefined,
    });
  });
});

describe("工具开关关闭态", () => {
  test("深色关闭轨道用 #3A3B3F，不跟下拉面板同色", () => {
    expect(toolPickerSource).toContain(
      'className="dark:data-unchecked:!bg-[var(--mw-settings-nav-surface)]"',
    );
  });
});

describe("tool picker panelOnly", () => {
  test("更多工具固定在列表下方", () => {
    const layout = toolPickerSource.slice(toolPickerSource.indexOf("const toolFooter"));
    expect(layout).toContain("shrink-0");
    expect(layout).toContain("min-h-0 flex-1 overflow-x-hidden overflow-y-auto");
    expect(layout.indexOf("{toolFooter}")).toBeGreaterThan(layout.indexOf("overflow-y-auto"));
    expect(layout).toContain("<MoreToolsIcon />");
    expect(layout).not.toContain("ChevronRight");
  });
});

describe("知识库浮层深色对齐专家", () => {
  test("搜索框用下拉描边，行悬停用 #525256", () => {
    const source = readFileSync(resolve(import.meta.dir, "./knowledge-picker.tsx"), "utf8");
    expect(source).toContain("dark:border-[color:var(--mw-dropdown-field-border)]");
    expect(source).toContain("dark:hover:bg-[var(--mw-dropdown-row-hover)]");
    expect(source).toContain("dark:bg-[var(--mw-dropdown-row-selected)]");
  });
});
