import { describe, expect, test } from "bun:test";

import { addSkillToken, readSkillTokens, removeSkillToken } from "./skill-tokens";

describe("readSkillTokens", () => {
  test("空草稿没有选中技能", () => {
    expect(readSkillTokens("")).toEqual([]);
    expect(readSkillTokens("帮我写个周报")).toEqual([]);
  });

  test("多选：草稿里的每个标记都是一个选中技能", () => {
    expect(readSkillTokens("[skill 写作] [skill 翻译] 帮我写个周报")).toEqual(["写作", "翻译"]);
  });

  test("读取两个旧 token 时转换为 canonical mobilework-skill-creator", () => {
    expect(readSkillTokens("[skill skill-manager] [skill skill-creator] 创建技能")).toEqual([
      "mobilework-skill-creator",
      "mobilework-skill-creator",
    ]);
  });
});

describe("addSkillToken", () => {
  test("空草稿", () => {
    expect(addSkillToken("", "写作")).toBe("[skill 写作] ");
  });

  test("新写入始终使用 canonical mobilework-skill-creator", () => {
    expect(addSkillToken("", "skill-manager")).toBe("[skill mobilework-skill-creator] ");
    expect(addSkillToken("", "skill-creator")).toBe("[skill mobilework-skill-creator] ");
  });

  test("保留已有正文", () => {
    expect(addSkillToken("帮我写个周报", "写作")).toBe("[skill 写作] 帮我写个周报");
  });

  test("第二个技能追加在已有技能之后（不覆盖、保持勾选顺序）", () => {
    const first = addSkillToken("帮我写个周报", "写作");
    expect(addSkillToken(first, "翻译")).toBe("[skill 写作] [skill 翻译] 帮我写个周报");
  });

  test("正文中间的标记不会被当作开头一段", () => {
    expect(addSkillToken("先 [skill 写作] 再说", "翻译")).toBe("[skill 翻译] 先 [skill 写作] 再说");
  });
});

describe("removeSkillToken", () => {
  test("取消勾选只删自己，其余技能与正文保持不变", () => {
    expect(removeSkillToken("[skill 写作] [skill 翻译] 帮我写个周报", "写作")).toBe(
      "[skill 翻译] 帮我写个周报",
    );
  });

  test("删掉最后一个技能后只剩正文", () => {
    expect(removeSkillToken("[skill 写作] 帮我写个周报", "写作")).toBe("帮我写个周报");
  });

  test("技能名里的正则元字符按字面处理", () => {
    expect(removeSkillToken("[skill c++] [skill c] 写点代码", "c++")).toBe("[skill c] 写点代码");
  });

  test("取消 canonical mobilework-skill-creator 同时移除 legacy token", () => {
    expect(removeSkillToken(
      "[skill skill-manager] [skill skill-creator] [skill mobilework-skill-creator] 创建技能",
      "mobilework-skill-creator",
    )).toBe("创建技能");
  });

  test("勾选后取消回到原草稿", () => {
    const draft = "帮我写个周报";
    expect(removeSkillToken(addSkillToken(draft, "写作"), "写作")).toBe(draft);
  });
});
