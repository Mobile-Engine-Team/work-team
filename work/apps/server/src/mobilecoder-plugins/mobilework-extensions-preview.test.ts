import { expect, test } from "bun:test";
import { OpenWorkExtensionsPreview } from "./mobilework-extensions-preview.js";

test("公众版仅注册保留的对话自动化工具", async () => {
  const plugin = await OpenWorkExtensionsPreview();
  expect(Object.keys(plugin.tool).sort()).toEqual([
    "mobilework_automation_create",
    "mobilework_automation_prepare",
  ]);
  const preparation = JSON.parse(await plugin.tool.mobilework_automation_prepare.execute());
  expect(preparation.requestId).toBeTruthy();
  expect(preparation.instructions).toContain("最多5条");
});

test("自动化提示词只引用仍可用的工具", async () => {
  const plugin = await OpenWorkExtensionsPreview();
  const output: { system: string[] } = { system: [] };
  await plugin["experimental.chat.system.transform"]({}, output);
  const prompt = output.system.join("\n");
  expect(prompt).toContain("mobilework_automation_prepare");
  expect(prompt).toContain("mobilework_automation_create");
  expect(prompt).not.toMatch(/openwork_ui_|openwork_extension_|recording_/);
});
