import { automationTools } from "./automation-tools.js";
import { declareSystemSection } from "./system-prompt-sections.js";

export const OpenWorkExtensionsPreview = async () => ({
  "experimental.chat.system.transform": async (_input: unknown, output: { system: string[] }) => {
    declareSystemSection(output, {
      id: "automation-creation",
      layer: "static",
      text: "用户要求创建定时、周期自动化任务时，先调用 mobilework_automation_prepare 获取规则，再用 mobilework_automation_create 创建；不要打开表单代替创建。",
    });
  },
  tool: automationTools(),
});
