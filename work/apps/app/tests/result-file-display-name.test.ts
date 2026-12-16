import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { resultFileDisplayName } from "../src/components/chat/message-list";

/**
 * 交付卡显示名决策：可见名必须锚定真实文件名（issue: 交付文件同名混淆）。
 *
 * 背景：agent 调用 result_file 时自拟的 title（如「鼎新杯案例修改版及摘要」）
 * 曾优先于真实文件名作为显示名 —— 同类任务下模型措辞趋同导致多张卡片显示
 * 完全同名、而实际磁盘文件不同（一张 .docx、一张 .md），文件一多极易混淆。
 * 修复后：文件名优先，title 仅在路径缺失时兜底。
 */
describe("resultFileDisplayName", () => {
  test("真实文件名优先于 agent 自拟标题（同名混淆根因用例）", () => {
    expect(
      resultFileDisplayName("/mobileworkspace/修改摘要.md", "鼎新杯案例修改版及摘要"),
    ).toBe("修改摘要.md");
    expect(
      resultFileDisplayName("/mobileworkspace/第五届鼎新杯案例-智慧运营.docx", "鼎新杯案例修改版及摘要"),
    ).toBe("第五届鼎新杯案例-智慧运营.docx");
  });

  test("URL 直链取 basename 并忽略查询串", () => {
    expect(
      resultFileDisplayName("https://example.com/reports/report.pdf?download=1", "下载报告"),
    ).toBe("report.pdf");
  });

  test("路径缺失时回退 agent 标题", () => {
    expect(resultFileDisplayName("", "案例修改版")).toBe("案例修改版");
  });

  test("标题为空白时回退文件名", () => {
    expect(resultFileDisplayName("/ws/report.md", "   ")).toBe("report.md");
  });

  test("两者皆缺时给出占位文案", () => {
    expect(resultFileDisplayName("", "")).toBe("结果文件");
    expect(resultFileDisplayName("", undefined)).toBe("结果文件");
  });

  test("文件卡片背景和箭头都能打开右侧栏", () => {
    const source = readFileSync(new URL("../src/components/chat/message-list.tsx", import.meta.url), "utf8");
    // 箭头是行内 span，点击冒泡到整行的预览处理，不再单独拦截。
    expect(source).toContain("onClick={canPreview ? handlePreview : undefined}");
    expect(source).toContain('<ArrowRight className="size-3.5" />');
    expect(source).not.toContain("event.stopPropagation()");
  });

  test("FileMessage 对 data: 直传 part 提供本地预览，工作区路径守卫保持", () => {
    const source = readFileSync(new URL("../src/components/chat/message-list.tsx", import.meta.url), "utf8");
    // data: URL（落盘上传失败回退）字节在本地：点击转 blob 走 openWorkbenchFilePreview。
    expect(source).toContain("handleLocalPreview");
    expect(source).toContain('openWorkbenchFilePreview(sessionId, { url: blobUrl, name: title })');
    // 可点条件 = 已核验目标命中 或 data: 本地可预览；二者皆无（如未核验 http:）仍不可点。
    expect(source).toContain("canOpen && \"cursor-pointer");
    expect(source).toContain("onClick={canOpen ? () => (openTarget ? onOpenTarget?.(openTarget) : void handleLocalPreview()) : undefined}");
  });
});

describe("user message bubble", () => {
  test("问题框用浅底和右上直角，不再用蓝渐变白字", () => {
    const source = readFileSync(new URL("../src/components/chat/message-list.tsx", import.meta.url), "utf8");
    const bubble = source.slice(source.indexOf("{hasTextContent && hasVisibleText"), source.indexOf("文件标记已在上方"));
    expect(bubble).toContain("rounded-[16px] rounded-tr-none");
    expect(bubble).toContain("bg-[var(--mw-home-page)]");
    expect(bubble).toContain("text-[14px]");
    expect(bubble).toContain("text-[var(--mw-gray-1)]");
    expect(bubble).not.toContain("mw-message-linear-bg");
  });
});
