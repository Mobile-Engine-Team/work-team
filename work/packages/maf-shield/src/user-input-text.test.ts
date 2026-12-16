// 「用户手打文本」提取的单测：钉住机器文案的完整格式——渲染层生产方
// （skill-display-names.ts / prompt-attachment-parts.ts）改格式时这里必须同步撞红。

import { describe, expect, test } from "bun:test";

import {
  extractUserTypedText,
  isMachineGeneratedUserText,
} from "./user-input-text";

describe("isMachineGeneratedUserText", () => {
  test("技能 Load 行（skillPromptRequestText 的完整输出）", () => {
    expect(isMachineGeneratedUserText("Load [skill mobilework-skill-creator] and follow its instructions.")).toBe(true);
  });

  test("落盘附件 leading text（tokens + policy 围栏，prompt-attachment-parts 的完整输出）", () => {
    const leading =
      "[附件文件:.mobilework/inbox/a.xlsx]\n" +
      "<mobilework-attachment-policy>\n本条消息附带了用户上传的文件……\n</mobilework-attachment-policy>\n";
    expect(isMachineGeneratedUserText(leading)).toBe(true);
  });

  test("只含附件标记、不含 policy 围栏也认", () => {
    expect(isMachineGeneratedUserText("[附件文件:.mobilework/inbox/a.txt]")).toBe(true);
  });

  test("用户手打文本不误伤：含 skill 字样的普通提问、含附件字样的提问", () => {
    expect(isMachineGeneratedUserText("帮我看看这个 skill 怎么写")).toBe(false);
    expect(isMachineGeneratedUserText("附件里的数据帮我汇总一下")).toBe(false);
    expect(isMachineGeneratedUserText("今天天气怎么样")).toBe(false);
  });

  test("空串/空白不算机器文案（由调用方按无内容处理）", () => {
    expect(isMachineGeneratedUserText("")).toBe(false);
    expect(isMachineGeneratedUserText("   ")).toBe(false);
  });
});

describe("extractUserTypedText", () => {
  test("手打文本 + 技能 Load 行 + 附件 leading：只留手打文本", () => {
    const text = extractUserTypedText([
      { type: "text", text: "[附件文件:.mobilework/inbox/a.xlsx]\n<mobilework-attachment-policy>\n…\n</mobilework-attachment-policy>\n" },
      { type: "text", text: "汇总这个表" },
      { type: "text", text: "Load [skill xlsx] and follow its instructions." },
    ]);
    expect(text).toBe("汇总这个表");
  });

  test("手打正文里混入 attachment-policy 围栏（粘贴回灌）：剥围栏段、送检剩余手打内容", () => {
    const text = extractUserTypedText([
      {
        type: "text",
        text: "请把我提供的资料制作成一套 PPT 演示文稿\n<mobilework-attachment-policy>\n本条消息附带了用户上传的文件……\n</mobilework-attachment-policy>\n补充一句要求",
      },
    ]);
    expect(text).toBe("请把我提供的资料制作成一套 PPT 演示文稿\n补充一句要求");
  });

  test("synthetic part（compaction 续跑等引擎合成）被跳过", () => {
    const text = extractUserTypedText([
      {
        type: "text",
        text: "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.",
        synthetic: true,
        metadata: { compaction_continue: true },
      },
    ]);
    expect(text).toBe("");
  });

  test("非 text part（file/agent）不参与", () => {
    const text = extractUserTypedText([
      { type: "file", url: "data:image/png;base64,xxx" },
      { type: "agent", name: "翻译专家" },
      { type: "text", text: "翻译这张图" },
    ]);
    expect(text).toBe("翻译这张图");
  });

  test("纯模板/纯合成消息返回空串（调用方跳过送检）", () => {
    expect(
      extractUserTypedText([{ type: "text", text: "Load [skill x] and follow its instructions." }]),
    ).toBe("");
    expect(extractUserTypedText([])).toBe("");
  });
});
