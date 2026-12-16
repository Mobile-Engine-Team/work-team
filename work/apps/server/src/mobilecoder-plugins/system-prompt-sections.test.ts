import { describe, expect, test } from "bun:test";

import {
  declareSystemSection,
  takeSystemSections,
  type SystemPromptSection,
} from "./system-prompt-sections.js";

describe("system prompt 段登记", () => {
  test("登记后段进数组、层进登记表，链尾可取出", () => {
    const output = { system: ["engine-e0"] };

    declareSystemSection(output, { id: "a", layer: "static", text: "段A" });
    declareSystemSection(output, { id: "b", layer: "control", text: "段B" });

    expect(output.system).toEqual(["engine-e0", "段A", "段B"]);
    expect(takeSystemSections(output.system)).toEqual([
      { id: "a", layer: "static", text: "段A" },
      { id: "b", layer: "control", text: "段B" },
    ]);
  });

  test("同一步里同 id 重复声明只注入一次", () => {
    const output = { system: ["engine-e0"] };
    const section: SystemPromptSection = { id: "dup", layer: "semi", text: "只应出现一次" };

    declareSystemSection(output, section);
    declareSystemSection(output, section);
    declareSystemSection(output, { ...section, text: "同 id 的第二次文本" });

    expect(output.system).toEqual(["engine-e0", "只应出现一次"]);
    expect(takeSystemSections(output.system)).toHaveLength(1);
  });

  test("取出即清空（同一数组不会被二次消费）", () => {
    const output = { system: ["engine-e0"] };
    declareSystemSection(output, { id: "a", layer: "dynamic", text: "段A" });

    expect(takeSystemSections(output.system)).toHaveLength(1);
    expect(takeSystemSections(output.system)).toEqual([]);
  });

  test("没有登记过的数组取到空列表", () => {
    expect(takeSystemSections(["engine-e0"])).toEqual([]);
  });

  test("登记表挂在 globalThis 的 Symbol.for 键上（跨打包副本共享）", () => {
    // 这条是回归守卫：插件各自被 bun build 打成独立入口时，多入口共用的模块会被内联进
    // 每个入口（不产出共享 chunk）。若登记表退回模块级变量，链尾插件读到的是另一份副本，
    // 所有段都会被判成"未登记"——本断言要求它挂在 globalThis 上。
    const output = { system: ["engine-e0"] };
    declareSystemSection(output, { id: "probe", layer: "static", text: "x" });

    const store = (globalThis as unknown as Record<symbol, unknown>)[
      Symbol.for("mobilework.system-prompt-sections")
    ];
    expect(store).toBeInstanceOf(WeakMap);
    const entries = (store as WeakMap<string[], Map<string, SystemPromptSection>>).get(output.system);
    expect(entries?.get("probe")).toEqual({ id: "probe", layer: "static", text: "x" });
  });
});
