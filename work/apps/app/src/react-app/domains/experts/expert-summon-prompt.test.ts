import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { expertSummonExamples, resolveSummonPrompt, summonPromptFor } from "./expert-summon-prompt";

describe("summonPromptFor", () => {
  test("入口显式 prompt 优先，回退包 preset 的 defaultPrompt", () => {
    expect(summonPromptFor({ defaultPrompt: "默认提示" }, "  显式提示  ")).toBe("显式提示");
    expect(summonPromptFor({ defaultPrompt: "默认提示" })).toBe("默认提示");
    expect(summonPromptFor({ defaultPrompt: "默认提示" }, "   ")).toBe("默认提示");
    expect(summonPromptFor({})).toBeUndefined();
    expect(summonPromptFor({ defaultPrompt: "" }, undefined)).toBeUndefined();
  });
});

describe("resolveSummonPrompt", () => {
  test("显式 prompt 与包 defaultPrompt 优先，空白显式值不挡回退", async () => {
    expect(await resolveSummonPrompt({
      source: { defaultPrompt: "默认提示" },
      isTeam: false,
      title: "文档专家",
      prompt: "  显式提示  ",
    })).toBe("显式提示");
    expect(await resolveSummonPrompt({
      source: { defaultPrompt: "默认提示" },
      isTeam: false,
      title: "文档专家",
      prompt: "   ",
    })).toBe("默认提示");
  });

  test("都为空时回退首个示例：专家团只看 quickPrompts，再空回退兜底句（输入框不再空白）", async () => {
    // 个人专家团常见 expert.json 形态：有 quick_prompts、没有 default_prompt。
    expect(await resolveSummonPrompt({
      source: { quickPrompts: ["团示例一", "团示例二"] },
      isTeam: true,
      title: "专家组",
    })).toBe("团示例一");
    expect(await resolveSummonPrompt({ source: {}, isTeam: true, title: "专家组" }))
      .toBe("帮我用专家组处理这个任务");
    expect(await resolveSummonPrompt({ source: {}, isTeam: false, title: "文档专家" }))
      .toBe("帮我用文档专家处理这个任务");
  });
});

describe("expertSummonExamples", () => {
  test("专家：详情接口示例优先并清洗空串，回退 preset quickPrompts", () => {
    expect(expertSummonExamples({
      isTeam: false,
      apiExpertPrompts: ["  举例一 ", "", "举例二"],
      preset: { quickPrompts: ["本地示例"] },
      title: "文档专家",
    })).toEqual(["举例一", "举例二"]);
    expect(expertSummonExamples({
      isTeam: false,
      preset: { quickPrompts: ["本地示例"] },
      title: "文档专家",
    })).toEqual(["本地示例"]);
  });

  test("专家团只看 preset quickPrompts，不读接口示例（与详情弹窗一致）", () => {
    expect(expertSummonExamples({
      isTeam: true,
      apiExpertPrompts: ["接口示例"],
      preset: { quickPrompts: ["团示例"] },
      title: "专家组",
    })).toEqual(["团示例"]);
  });

  test("示例为空时回退通用兜底句", () => {
    expect(expertSummonExamples({ isTeam: false, preset: {}, title: "文档专家" }))
      .toEqual(["帮我用文档专家处理这个任务"]);
    expect(expertSummonExamples({ isTeam: true, preset: {}, title: "专家组" }))
      .toEqual(["帮我用专家组处理这个任务"]);
  });
});

describe("召唤预填取值接线", () => {
  test("详情弹窗示例与专家市场召唤共用同一取值口径", () => {
    const promptSource = readFileSync(new URL("./expert-summon-prompt.ts", import.meta.url), "utf8");
    expect(promptSource).toContain("export function expertSummonExamples(");
    expect(promptSource).toContain("export async function resolveSummonPrompt(");
    const detailSource = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    // 详情弹窗示例区与市场 finishSummon* 都调同一实现。
    expect(detailSource).toContain("const examples = expertSummonExamples({");
    expect(detailSource).toContain("const prompt = await resolveSummonPrompt({");
  });
});
