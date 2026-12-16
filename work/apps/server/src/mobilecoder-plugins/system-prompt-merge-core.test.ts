import { describe, expect, test } from "bun:test";

import {
  composeSystemPrompt,
  SYSTEM_PROMPT_MERGE_SEPARATOR,
} from "./system-prompt-merge-core.js";
import type { SystemPromptLayer, SystemPromptSection } from "./system-prompt-sections.js";
import {
  VENUSGUARD_POLICY_PREFIX,
  VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX,
} from "./venusguard-system-sections.js";

const E0 = "engine-e0（agent prompt + 引擎段 + user.system）";
const POLICY_INNER = `${VENUSGUARD_POLICY_PREFIX}\nA security plugin (MobileWorkGuard) is active…\n</security_policy_output_rules>`;
const POLICY_DIRECT = POLICY_INNER;
const WITHHOLD_INNER = `${VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX}\nReply with exactly one character: "."`;

/** 厂商 `wrapMarker()` 的等价写法（marker 形态）。 */
const generalMarker = (text: string) => `<venusguard-general>\n${text}\n</venusguard-general>`;
const withholdMarker = (text: string) => `<venusguard-withhold>\n${text}\n</venusguard-withhold>`;

function section(id: string, layer: SystemPromptLayer, text: string): SystemPromptSection {
  return { id, layer, text };
}

describe("composeSystemPrompt（分层与合并）", () => {
  test("没有登记段时按原顺序拼成 1 条，字节与合并前一致", () => {
    const result = composeSystemPrompt([E0, "插件段1", "插件段2"], []);

    expect(result.system).toEqual([[E0, "插件段1", "插件段2"].join(SYSTEM_PROMPT_MERGE_SEPARATOR)]);
    expect(result.withheld).toBe(false);
    expect(result.unregistered).toEqual(["插件段1", "插件段2"]);
  });

  test("按 static → dynamic → 未登记 → semi → control 重排，同层保持投递序", () => {
    const system = [E0, "尾锚", "动态段", "未登记段", "半静态段", "静态段B", "静态段A"];
    const sections = [
      section("tail", "control", "尾锚"),
      section("dyn", "dynamic", "动态段"),
      section("semi", "semi", "半静态段"),
      section("b", "static", "静态段B"),
      section("a", "static", "静态段A"),
    ];

    const result = composeSystemPrompt(system, sections);

    expect(result.system).toEqual([
      [E0, "静态段B", "静态段A", "动态段", "未登记段", "半静态段", "尾锚"].join(
        SYSTEM_PROMPT_MERGE_SEPARATOR,
      ),
    ]);
    expect(result.unregistered).toEqual(["未登记段"]);
  });

  test("e[0] 恒定最前", () => {
    const result = composeSystemPrompt([E0, "静态段"], [section("a", "static", "静态段")]);

    expect(result.system[0]).toBe([E0, "静态段"].join(SYSTEM_PROMPT_MERGE_SEPARATOR));
  });

  test("尾锚（control）永远在整条 system 最后", () => {
    const system = ["尾锚", E0, "静态段", "未登记段"];
    const sections = [section("tail", "control", "尾锚"), section("st", "static", "静态段")];

    const result = composeSystemPrompt(system, sections);

    expect(result.system[0]?.endsWith("尾锚")).toBe(true);
  });

  test("同文本多段按出现顺序配对，后一段算未登记", () => {
    const result = composeSystemPrompt([E0, "重复段", "重复段"], [section("one", "static", "重复段")]);

    expect(result.unregistered).toEqual(["重复段"]);
    expect(result.system[0]).toBe([E0, "重复段", "重复段"].join(SYSTEM_PROMPT_MERGE_SEPARATOR));
  });

  test("空数组保持为空", () => {
    expect(composeSystemPrompt([], [])).toEqual({
      system: [],
      withheld: false,
      droppedSections: 0,
      unregistered: [],
    });
  });

  test("只有 1 段时幂等（不追加连接符）", () => {
    expect(composeSystemPrompt(["only-one"], []).system).toEqual(["only-one"]);
  });
});

describe("composeSystemPrompt（VenusGuard 形态）", () => {
  test("direct 形态：策略段放在静态层末尾", () => {
    const result = composeSystemPrompt([E0, POLICY_DIRECT, "静态段"], [
      section("a", "static", "静态段"),
    ]);

    expect(result.withheld).toBe(false);
    expect(result.system).toEqual([[E0, "静态段", POLICY_DIRECT].join(SYSTEM_PROMPT_MERGE_SEPARATOR)]);
  });

  test("marker 形态：general 外壳剥壳后放在静态层末尾", () => {
    const result = composeSystemPrompt([E0, generalMarker(POLICY_INNER), "静态段"], [
      section("a", "static", "静态段"),
    ]);

    expect(result.withheld).toBe(false);
    expect(result.system).toEqual([[E0, "静态段", POLICY_INNER].join(SYSTEM_PROMPT_MERGE_SEPARATOR)]);
  });

  test("marker 形态：withhold 外壳只留内层文本，其余段全丢（且它不在首位）", () => {
    const system = [E0, generalMarker(POLICY_INNER), withholdMarker(WITHHOLD_INNER), "插件段"];

    const result = composeSystemPrompt(system, []);

    expect(result.withheld).toBe(true);
    expect(result.system).toEqual([WITHHOLD_INNER]);
    expect(result.droppedSections).toBe(3);
  });

  test("direct 形态接管步（占位提示在首位）只留占位提示", () => {
    const result = composeSystemPrompt([WITHHOLD_INNER, "你运行在 MobileWork 内部…", "再次强调：…"], []);

    expect(result.withheld).toBe(true);
    expect(result.system).toEqual([WITHHOLD_INNER]);
    expect(result.droppedSections).toBe(2);
  });

  test("普通段只是以 'Do not' 开头不会被误判为接管", () => {
    const result = composeSystemPrompt(["Do not invent file paths.", "second"], []);

    expect(result.withheld).toBe(false);
    expect(result.system).toEqual([
      ["Do not invent file paths.", "second"].join(SYSTEM_PROMPT_MERGE_SEPARATOR),
    ]);
  });
});
