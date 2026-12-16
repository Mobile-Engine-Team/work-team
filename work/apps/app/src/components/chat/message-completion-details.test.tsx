import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { UIMessage } from "ai";
import { MessageCompletionDetails } from "./message-completion-details";

const messages: UIMessage[] = [{ id: "m", role: "assistant", parts: [], metadata: { opencode: { modelID: "auto", providerID: "mw-auto", responseModel: "deepseek-v4-flash", completed: Date.now() } } }];
test("生成中不显示；结束后模型完整显示，时间提供悬停入口", () => {
  expect(renderToStaticMarkup(<MessageCompletionDetails messages={messages} running />)).toBe("");
  const html = renderToStaticMarkup(<MessageCompletionDetails messages={messages} />);
  expect(html).toContain("自动（deepseek-v4-flash）");
  expect(html).toContain("min-w-0 truncate select-none");
  expect(html).not.toContain("flex-1 truncate");
  expect(html).not.toContain("flex-wrap");
  expect(html).toContain('data-slot="tooltip-trigger"');
  expect(html.indexOf("使用模型")).toBeLessThan(html.indexOf("生成完成时间"));
});
test("字段缺失降级，模型名称按文本转义", () => {
  expect(renderToStaticMarkup(<MessageCompletionDetails messages={[]} />)).toContain("--");
  const escaped: UIMessage[] = [{ id: "x", role: "assistant", parts: [], metadata: { opencode: { modelID: "m", providerID: "p", responseModel: "<script>alert(1)</script>" } } }];
  const html = renderToStaticMarkup(<MessageCompletionDetails messages={escaped} />);
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
});
