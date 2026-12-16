/**
 * system prompt 的静态守护：谁可以写 `output.system`、每一段属于哪一层。
 *
 * 两个不变量：
 *
 * 1. **只有一个数组写者**：除链尾合成插件与其登记助手之外，任何插件都不得直接
 *    `push` / `splice` / 赋值 `output.system`（读不算）。新增贡献者必须走
 *    `declareSystemSection()`，否则会在运行时被链尾插件按"未登记 → dynamic 尾"处理并告警。
 * 2. **层是显式契约**：`declareSystemSection()` 调用的 `id` / `layer` 必须写字面量，
 *    且 (文件 → id/layer 集合) 与下面这张表一致 —— 新贡献者、改层、改 id 都必须在这里同步，
 *    否则本测试红。这也是当前没有 ESLint/Biome 可用时的替代守卫。
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = import.meta.dir;

/** 允许直接改写 `output.system` 的文件：唯一数组写者 + 统一登记助手。 */
const WRITE_ALLOWLIST = new Set(["mobilework-system-prompt-merge.ts", "system-prompt-sections.ts"]);

const WRITE_PATTERNS = [
  /output\.system\.(push|unshift|pop|shift|splice|sort|reverse|fill|copyWithin)\s*\(/,
  /output\.system\.length\s*=/,
  /output\.system\s*=/,
  /output\.system\[[^\]]*\]\s*=/,
];

const ALLOWED_LAYERS = new Set(["static", "semi", "dynamic", "control"]);

/** 期望契约：文件 → (id, layer) 集合。 */
const EXPECTED_SECTIONS: Record<string, Array<[string, string]>> = {
  "mobilework-capabilities-knowledge.ts": [["capabilities-knowledge", "static"]],
  "mobilework-extensions-preview.ts": [
    ["automation-creation", "static"],
  ],
  "mobilework-language-policy.ts": [
    ["language-constraint", "static"],
    ["language-tail-reminder", "control"],
  ],
  "mobilework-compaction-language.ts": [["compaction-language-constraint", "static"]],
  "mobilework-todo-language.ts": [["todo-progress-maintenance", "static"]],
  "skill-policy-core.ts": [["skill-policy", "semi"]],
  "mobilework-expert-manager-core.ts": [["expert-manager", "semi"]],
};

/** 去掉注释后再扫描，避免文档里提到的写法被误判。 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function pluginSources(): Array<{ name: string; code: string }> {
  return readdirSync(DIR)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => ({ name, code: stripComments(readFileSync(join(DIR, name), "utf8")) }));
}

function declaredSections(code: string): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const match of code.matchAll(/declareSystemSection\(/g)) {
    // 跳过定义点（`export function declareSystemSection(`）——只看调用点。
    const before = code.slice(Math.max(0, match.index - 40), match.index);
    if (/function\s+$/.test(before)) continue;
    const window = code.slice(match.index, match.index + 400);
    const id = /id:\s*"([^"]+)"/.exec(window)?.[1];
    const layer = /layer:\s*"([^"]+)"/.exec(window)?.[1];
    if (!id || !layer) {
      throw new Error(
        "declareSystemSection() 的 id / layer 必须写字面量："
        + `片段 ${JSON.stringify(window.slice(0, 120))}`,
      );
    }
    found.push([id, layer]);
  }
  return found;
}

describe("system prompt 写者守卫", () => {
  test("除链尾合成插件与登记助手外，没有插件直接改写 output.system", () => {
    const offenders: string[] = [];
    for (const { name, code } of pluginSources()) {
      if (WRITE_ALLOWLIST.has(name)) continue;
      if (WRITE_PATTERNS.some((pattern) => pattern.test(code))) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});

describe("system prompt 层契约", () => {
  test("每个 declareSystemSection 调用的层都在允许集合内，且字面量可解析", () => {
    const parsed: Record<string, Array<[string, string]>> = {};
    for (const { name, code } of pluginSources()) {
      const sections = declaredSections(code);
      if (sections.length === 0) continue;
      for (const [, layer] of sections) expect(ALLOWED_LAYERS.has(layer)).toBe(true);
      parsed[name] = sections;
    }
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(EXPECTED_SECTIONS).sort());
  });

  test("文件 → (id, layer) 集合与期望表一致（去重后比较）", () => {
    for (const { name, code } of pluginSources()) {
      const expected = EXPECTED_SECTIONS[name];
      if (!expected) continue;
      const actual = [...new Set(declaredSections(code).map(([id, layer]) => `${id}:${layer}`))].sort();
      const wanted = [...new Set(expected.map(([id, layer]) => `${id}:${layer}`))].sort();
      expect(actual).toEqual(wanted);
    }
  });
});
