// 规范文档一致性守卫（`pnpm test:docs`）。
//
// 只守护「文档 ↔ 文档」「文档 ↔ 脚本」的一致性，防止规范被误改后静默漂移：
//   1) 每个 `CLAUDE.md` 与同级 `AGENTS.md` 逐字节一致（根 `AGENTS.md` 的硬约束）。
//   2) 根 `AGENTS.md` 引用的模块 `AGENTS.md` 真实存在（仓库布局漂移会被拦住）。
//   3) 规范文档里写的 `pnpm <script>` 真实存在于 `package.json`（清单/命令漂移会被拦住）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 递归查找指定文件名的文件，跳过依赖/产物/版本控制目录。 */
function findFiles(dir, name, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist" || entry.name === "build") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      findFiles(full, name, acc);
    } else if (entry.name === name) {
      acc.push(full);
    }
  }
  return acc;
}

/** 规范文档中出现的 pnpm 调用，取脚本名；`--filter` 形式与通配形式无法静态判定，跳过。 */
const PNPM_BUILTINS = new Set([
  "install", "add", "remove", "dlx", "exec", "run", "why", "outdated", "pack", "publish",
  "audit", "ls", "list", "patch", "rebuild", "prune", "fetch", "import", "link", "init",
  "create", "env", "config", "doctor", "licenses", "root", "store", "update", "up", "version", "help",
]);

function pnpmScriptsReferencedIn(docPath) {
  const text = readFileSync(docPath, "utf8");
  const names = new Set();
  for (const [, name] of text.matchAll(/pnpm\s+([a-z][a-z0-9:.*-]*)/g)) {
    if (name.includes("*") || PNPM_BUILTINS.has(name)) continue;
    if (!name.includes(":") && !["typecheck", "build", "dev", "test"].includes(name)) continue;
    names.add(name);
  }
  return names;
}

test("每个 CLAUDE.md 与同级 AGENTS.md 逐字节一致", () => {
  const claudeFiles = findFiles(repoRoot, "CLAUDE.md");
  assert.ok(claudeFiles.length > 0, "仓库中应至少存在一个 CLAUDE.md");
  for (const claude of claudeFiles) {
    const agents = join(dirname(claude), "AGENTS.md");
    assert.ok(existsSync(agents), `${relative(repoRoot, claude)} 缺少同级的 AGENTS.md`);
    assert.equal(
      readFileSync(claude, "utf8"),
      readFileSync(agents, "utf8"),
      `${relative(repoRoot, claude)} 必须与同级 AGENTS.md 逐字节一致（改一个必须同改另一个）`,
    );
  }
});

test("根 AGENTS.md 引用的模块 AGENTS.md 都存在", () => {
  const text = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
  const refs = new Set([...text.matchAll(/`([^`\n]*AGENTS\.md)`/g)].map(([, ref]) => ref.trim()));
  for (const ref of refs) {
    if (ref.startsWith("http") || ref.includes("<")) continue;
    assert.ok(existsSync(join(repoRoot, ref)), `根 AGENTS.md 引用了不存在的 ${ref}`);
  }
});

test("规范文档里写的 pnpm 脚本都存在于 package.json", () => {
  const { scripts } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const docs = ["AGENTS.md", "docs/pre-pr-test-checklist.md"];
  const missing = [];
  for (const doc of docs) {
    for (const name of pnpmScriptsReferencedIn(join(repoRoot, doc))) {
      if (!(name in scripts)) missing.push(`${doc}: pnpm ${name}`);
    }
  }
  assert.deepEqual(missing, [], `规范文档引用了 package.json 中不存在的脚本：\n${missing.join("\n")}`);
});
