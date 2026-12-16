/**
 * MobileWork todowrite 语言约束 —— 待办标题中文化。
 *
 * 界面把 todowrite 的待办列表直接展示给用户，但引擎内置的 todowrite 描述
 * （todowrite.txt，编进引擎二进制）是英文，模型倾向用英文写 content 标题，
 * 待办卡片因此整列英文。引擎二进制不可改，唯一缝隙是 `tool.definition` hook：
 * 每次解析工具定义时回调，可改写 description（见 opencode tool/registry.ts）。
 * 这里给 todowrite 的描述追加一句中文标题要求。
 *
 * 引擎侧无法获知 UI locale，与白牌口径一致恒定注入中文（同 #709 的引擎侧
 * 提示词中文化）。幂等由调用方保证——该 hook 每次拿到的是引擎原始描述。
 *
 * 另有一段「待办进度维护」静态段：引擎没有 todoread，也不会在 idle 时自动收尾，
 * 清单只由模型调用 todowrite 更新。实测模型常常只在计划阶段写一次，之后完成也不
 * 回写，界面步骤条因此永远停在旧步骤。这里明确要求逐项更新并在回答结束前收尾。
 */

import { declareSystemSection } from "./system-prompt-sections.js";

const TODOWRITE_ZH_SUFFIX =
  "\n\n语言要求：todos 数组中每一项的 content（待办事项标题）必须使用简体中文填写，" +
  "界面会把待办列表原样展示给中文用户。status / priority 的枚举取值保持英文不变。";

const TODO_PROGRESS_RULE =
  "\n\n待办进度维护（已建立待办清单时必须执行）：\n" +
  "1. 每完成一项，立即调用 todowrite 把该项标记为 completed；开始下一项时把该项标记为 in_progress。\n" +
  "2. 结束本轮回答前必须再调用一次 todowrite 收尾：已完成的项为 completed，不再执行的项为 cancelled，" +
  "清单里不得留下过期的 in_progress。\n" +
  "3. 界面会实时展示该清单，清单状态必须反映真实进度，不能只在计划阶段写一次。";

export const OpenWorkTodoLanguage = async () => ({
  "tool.definition": async (input: { toolID: string }, output: { description: string }) => {
    if (input.toolID !== "todowrite") return;
    if (output.description.includes(TODOWRITE_ZH_SUFFIX)) return;
    output.description += TODOWRITE_ZH_SUFFIX;
  },
  "experimental.chat.system.transform": async (
    _input: { sessionID: string },
    output: { system: string[] },
  ) => {
    declareSystemSection(output, {
      id: "todo-progress-maintenance",
      layer: "static",
      text: TODO_PROGRESS_RULE,
    });
  },
});

export default OpenWorkTodoLanguage;
