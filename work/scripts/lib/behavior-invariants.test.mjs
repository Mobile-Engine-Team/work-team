// 行为守则守卫（`pnpm test:invariants`）。
//
// 这份目录只写「产品视角的用户行为」，不写代码。守卫因此守护两件事：
//   1) 结构：索引表与模块文件一一对应、章节齐全且顺序固定、编号连续不重复、交叉引用有效。
//   2) 边界：文件里不得出现代码——反引号、仓库路径、文件后缀、函数调用、蛇形/大写下划线标识符、
//      「证据：」行与测试命令。产品文本混进代码会让这份契约失去可读性，也让「改行为先读守则」失效。
//
// 语义（条目说得对不对）不由本脚本校验，靠评审 + 实机验收。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const invariantsDir = join(repoRoot, "invariants");
const indexFile = join(invariantsDir, "README.md");
const templateFile = join(invariantsDir, "_TEMPLATE.md");

/** 章节顺序（模块文件必须按此顺序出现；本目录不含「证据索引」）。 */
const REQUIRED_SECTIONS = [
  "## 1. 总览",
  "## 2. 新增",
  "## 3. 修改",
  "## 4. 删除",
  "## 5. 生效与状态",
  "## 6. 可见性与入口",
  "## 7. 失败与边界",
  "## 8. 禁止事项",
  "## 失效条目",
];

/** 模块文件清单（`invariants/` 下除索引与模板外的 .md）。 */
function moduleFiles() {
  return readdirSync(invariantsDir)
    .filter((name) => name.endsWith(".md") && name !== "README.md" && name !== "_TEMPLATE.md")
    .sort()
    .map((name) => join(invariantsDir, name));
}

/** 解析索引表：`| [`file.md`](./file.md) | PFX | 覆盖范围 |`。 */
function indexEntries() {
  const text = readFileSync(indexFile, "utf8");
  const rows = [];
  for (const line of text.split("\n")) {
    const match = line.match(/^\|\s*\[`([^`]+)`\]\(\.\/([^)]+)\)\s*\|\s*([A-Z]{2,6})\s*\|/);
    if (match) rows.push({ label: match[1], file: match[2], prefix: match[3] });
  }
  return rows;
}

/** 抽出一个模块文件里声明的编号前缀。 */
function declaredPrefix(text, file) {
  const match = text.match(/^>\s*编号前缀：([A-Z]{2,6})\s*｜/m);
  assert.ok(match, `${relative(repoRoot, file)} 头部缺少「> 编号前缀：XXX ｜ …」声明`);
  return match[1];
}

/**
 * 抽出所有条目：`- **PFX-N｜结论。** 说明`。
 * 返回 { id, number, text, retired, line }，retired = 位于「## 失效条目」之后。
 */
function entriesOf(text, prefix, file) {
  const lines = text.split("\n");
  const retiredFrom = lines.findIndex((line) => line.startsWith("## 失效条目"));
  assert.notEqual(retiredFrom, -1, `${relative(repoRoot, file)} 缺少「## 失效条目」章节`);
  const entries = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^- \*\*([A-Z]{2,6})-(\d+)｜(.+?)\*\*/);
    if (!match) continue;
    const [, idPrefix, , title] = match;
    assert.equal(
      idPrefix,
      prefix,
      `${relative(repoRoot, file)}:${i + 1} 条目编号前缀 ${idPrefix} 与文件声明 ${prefix} 不一致`,
    );
    entries.push({
      id: `${idPrefix}-${match[2]}`,
      number: Number(match[2]),
      title,
      line: i + 1,
      retired: i > retiredFrom,
    });
  }
  return entries;
}

/** 代码泄漏模式：命中即失败。顺序即报错信息的呈现顺序。 */
const CODE_LEAK_PATTERNS = [
  { pattern: /`/, hint: "反引号（代码格式）：产品文本用「」引用界面文案" },
  { pattern: /(?<![\w./-])(?:apps|packages|prds|scripts|invariants|deploy|evals|examples|packaging|patches|changelog)\/[^\s，。；）]*/, hint: "仓库路径" },
  { pattern: /(?<![\w./-])docs\/[^\s，。；）]*/, hint: "仓库路径" },
  { pattern: /\b[\w-]+\.(?:ts|tsx|mts|cts|mjs|cjs|jsx|js|json|jsonc|css|scss|md|markdown|test)\b/, hint: "文件名或后缀" },
  { pattern: /证据：/, hint: "证据行：本目录只写产品行为，不写代码/测试出处" },
  { pattern: /\b(?:pnpm|npx|bun\s+test|node\s+--test|node\s+--test)\b/, hint: "命令" },
  { pattern: /[A-Za-z_$][\w$]*\(/, hint: "函数调用语法" },
  { pattern: /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/, hint: "蛇形命名（内部标识符）" },
  { pattern: /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, hint: "大写下划线常量（内部标识符）" },
];

/** 逐行找出代码泄漏。 */
function codeLeaks(text) {
  const leaks = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const { pattern, hint } of CODE_LEAK_PATTERNS) {
      const match = line.match(pattern);
      if (match) {
        leaks.push(`${i + 1} 行命中${hint}：${match[0]}`);
        break;
      }
    }
  }
  return leaks;
}

test("索引表与 invariants 下的模块文件一一对应", () => {
  const rows = indexEntries();
  assert.ok(rows.length >= 10, `索引表至少应登记 10 个模块，当前 ${rows.length}`);
  const rowsByFile = new Map();
  for (const row of rows) {
    assert.ok(!rowsByFile.has(row.file), `索引表重复登记 ${row.file}`);
    rowsByFile.set(row.file, row);
    assert.ok(
      existsSync(join(invariantsDir, row.file)),
      `索引表登记了不存在的 invariants/${row.file}（新增模块文件后同步索引表）`,
    );
  }
  const missing = moduleFiles()
    .map((file) => relative(invariantsDir, file))
    .filter((name) => !rowsByFile.has(name));
  assert.deepEqual(missing, [], `以下模块文件未登记进 README 索引表：${missing.join("、")}`);
});

test("每个模块文件：前缀唯一、章节齐全且顺序正确、头部不含代码入口", () => {
  const seenPrefix = new Map();
  for (const row of indexEntries()) {
    if (seenPrefix.has(row.prefix)) {
      throw new Error(`编号前缀 ${row.prefix} 被 ${seenPrefix.get(row.prefix)} 与 ${row.file} 重复使用`);
    }
    seenPrefix.set(row.prefix, row.file);
  }

  for (const file of moduleFiles()) {
    const rel = relative(repoRoot, file);
    const text = readFileSync(file, "utf8");
    assert.match(text.split("\n")[0], /^# .+/, `${rel} 第一行必须是模块标题`);
    assert.ok(
      !text.includes("主要代码入口"),
      `${rel} 头部不得出现「主要代码入口」：本目录只写产品视角文本`,
    );

    const prefix = declaredPrefix(text, file);
    assert.equal(
      indexEntries().find((row) => row.file === relative(invariantsDir, file))?.prefix,
      prefix,
      `${rel} 声明的编号前缀与 README 索引表不一致`,
    );

    let cursor = -1;
    for (const section of REQUIRED_SECTIONS) {
      const at = text.indexOf(section);
      assert.notEqual(at, -1, `${rel} 缺少章节「${section}」（章节齐全才能横向对照，无内容写「（本模块无此类行为）」）`);
      assert.ok(at > cursor, `${rel} 章节顺序必须为：${REQUIRED_SECTIONS.join(" → ")}`);
      cursor = at;
    }
  }
});

test("编号连续不重复、交叉引用有效", () => {
  const problems = [];
  const allIds = new Set();
  const parsed = [];
  for (const file of moduleFiles()) {
    const rel = relative(repoRoot, file);
    const text = readFileSync(file, "utf8");
    const prefix = declaredPrefix(text, file);
    const entries = entriesOf(text, prefix, file);
    assert.ok(entries.length > 0, `${rel} 至少要有一条守则`);
    parsed.push({ rel, text, entries, prefix });
    for (const entry of entries) allIds.add(entry.id);
  }

  for (const { rel, text, entries, prefix } of parsed) {
    const byId = new Map();
    for (const entry of entries) {
      if (byId.has(entry.id)) {
        problems.push(`${rel}:${entry.line} 编号 ${entry.id} 重复（与第 ${byId.get(entry.id).line} 行冲突）`);
      }
      byId.set(entry.id, entry);
    }
    const numbers = [...byId.values()].map((entry) => entry.number).sort((a, b) => a - b);
    for (let i = 0; i < numbers.length; i += 1) {
      if (numbers[i] !== i + 1) {
        problems.push(
          `${rel} 编号必须从 ${prefix}-1 起连续：缺 ${prefix}-${i + 1}` +
            `（作废条目移入「## 失效条目」并保留编号，不要留空号）`,
        );
        break;
      }
    }
    for (const [, list] of text.matchAll(/见\s*([A-Z]{2,6}-\d+(?:\s*、\s*[A-Z]{2,6}-\d+)*)/g)) {
      for (const id of list.split("、").map((part) => part.trim())) {
        if (!allIds.has(id)) problems.push(`${rel} 交叉引用「见 ${id}」指向不存在的条目编号`);
      }
    }
  }
  assert.deepEqual(problems, [], `行为守则校验失败：\n${problems.join("\n")}`);
});

test("模块文件里不得出现代码（路径、文件名、函数、内部标识符、测试引用）", () => {
  const problems = [];
  for (const file of moduleFiles()) {
    const rel = relative(repoRoot, file);
    for (const leak of codeLeaks(readFileSync(file, "utf8"))) {
      problems.push(`${rel} ${leak}`);
    }
  }
  assert.deepEqual(
    problems,
    [],
    `守则里出现了代码——这份目录只写产品视角的用户行为：\n${problems.join("\n")}`,
  );
});

test("模板与索引自身可解析（复制模板生成的模块文件必须能通过校验）", () => {
  assert.ok(existsSync(templateFile), "缺少 invariants/_TEMPLATE.md");
  const template = readFileSync(templateFile, "utf8");
  for (const section of REQUIRED_SECTIONS) {
    assert.ok(template.includes(section), `_TEMPLATE.md 缺少章节「${section}」`);
  }
  assert.ok(!template.includes("主要代码入口"), "_TEMPLATE.md 不得出现「主要代码入口」");
});
