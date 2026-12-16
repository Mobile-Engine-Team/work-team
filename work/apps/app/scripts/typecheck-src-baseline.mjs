#!/usr/bin/env node
/**
 * 渲染层 typecheck 棘轮闸门（@mobilework/app）。
 *
 * 背景：`tsc -p tsconfig.json` 在 develop 上有 19 个既有错误，全部落在浏览器、业务系统、
 * 知识中心三个**其他团队负责**的域里。按约定本团队不改这三个域的代码（只在错误处留了
 * `[跨团队遗留 · <团队>]` 注释），但渲染层的 typecheck 又必须挂进 CI 防漂移——否则我们会
 * 重演 2026-09 那次「29 个错误无人发现」。
 *
 * 折中就是棘轮（ratchet）：
 *   - 只容忍 TOLERATED 里逐文件登记的条数；
 *   - 出现未登记文件、或已登记文件条数上涨 → 失败（任何人引入新错误都会立刻挡 CI）；
 *   - 条数下降 → 通过，但提示收紧白名单（其他团队修好后我们跟着减）。
 *
 * 因此「其他团队不可修改」不是靠嘴约定，而是：他们改他们自己的，我们不加、也不替他们修。
 * 每个白名单条目的归属与修复条件见
 * docs/fix-records/2026-09-23-develop-app-test-and-typecheck-baseline.md。
 *
 * 判定逻辑（parseTypecheckErrors / evaluateBaseline）是纯函数，由
 * scripts/typecheck-src-baseline.test.mjs 覆盖，避免闸门本身悄悄失效。
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 其他团队负责的域，按文件登记容忍条数。
 * 键是 tsconfig.json 所在目录（apps/app）下的相对路径，与 tsc 输出的路径一致。
 */
export const TOLERATED = new Map([
  // 自动化团队：expertSummon.kind 联合类型只有 local/team/asset，但召唤数智员工后会把 "staff" 写进去，
  // 三处写入/两处比较因此报 TS2322/TS2367（共 6 条）。修法是自动化侧放宽联合类型并同步消费方判定。
  ["src/react-app/domains/automation/automation-expert-pick-handoff.ts", { count: 1, owner: "自动化团队" }],
  ["src/react-app/domains/automation/automation-runner.ts", { count: 2, owner: "自动化团队" }],
  ["src/react-app/domains/automation/create-automation-modal.tsx", { count: 3, owner: "自动化团队" }],
]);

/**
 * 测试工程（`tsconfig.test.json`：src/**\/*.test.ts(x) + scripts/** + tests/**）的白名单。
 *
 * 与 TOLERATED 分表的原因：测试工程的报错先按文件落在自动化域——同样是「其他团队不可修改」，
 * 但另一个 project 的容忍条数需要独立棘轮，否则一表的改动会让另一表悄悄失去约束。
 */
export const TOLERATED_TEST = new Map([
  // 自动化团队：expertSummon.kind 联合类型缺 "staff"，与源码工程同一处缺陷。
  ["src/react-app/domains/automation/automation-expert-pick-handoff.ts", { count: 1, owner: "自动化团队" }],
  ["src/react-app/domains/automation/automation-runner.ts", { count: 2, owner: "自动化团队" }],
  ["src/react-app/domains/automation/automation-expert-pick-handoff.test.ts", { count: 1, owner: "自动化团队" }],
  ["src/react-app/domains/automation/automation-expiry.test.ts", { count: 1, owner: "自动化团队" }],
  ["src/react-app/domains/automation/expert-binding.test.ts", { count: 1, owner: "自动化团队" }],
  ["src/react-app/domains/automation/session-completion-lifecycle.test.ts", { count: 2, owner: "自动化团队" }],
]);

/** 每个 typecheck 项目：tsconfig + 白名单 + 人读名称。 */
const PROJECTS = {
  src: { config: "tsconfig.json", tolerated: TOLERATED, label: "渲染层" },
  test: { config: "tsconfig.test.json", tolerated: TOLERATED_TEST, label: "测试工程" },
};

const ERROR_LINE = /^(?<file>[^(]+)\((?<line>\d+),(?<col>\d+)\): error (?<code>TS\d+):/;

/** 从 `tsc --pretty false` 的输出里按文件汇总错误条数。 */
export function parseTypecheckErrors(output) {
  const errorsByFile = new Map();
  for (const rawLine of String(output).split("\n")) {
    const match = ERROR_LINE.exec(rawLine.trim());
    if (!match?.groups) continue;
    const file = match.groups.file.trim();
    errorsByFile.set(file, (errorsByFile.get(file) ?? 0) + 1);
  }
  return errorsByFile;
}

/**
 * 按白名单判定是否放行。
 * 只有「未登记文件」与「已登记文件条数上涨」算违规；条数下降只提示收紧。
 */
export function evaluateBaseline(errorsByFile, tolerated) {
  const unexpected = [];
  const grown = [];
  for (const [file, count] of errorsByFile) {
    const allowed = tolerated.get(file);
    if (!allowed) {
      unexpected.push({ file, count });
    } else if (count > allowed.count) {
      grown.push({ file, count, allowed: allowed.count, owner: allowed.owner });
    }
  }
  const toleratedTotal = [...tolerated.values()].reduce((sum, item) => sum + item.count, 0);
  const actualTotal = [...errorsByFile.values()].reduce((sum, count) => sum + count, 0);
  return {
    unexpected,
    grown,
    actualTotal,
    toleratedTotal,
    failed: unexpected.length > 0 || grown.length > 0,
    canTighten: actualTotal < toleratedTotal,
  };
}

export function resolveTsc() {
  return createRequire(import.meta.url).resolve("typescript/bin/tsc");
}

function runCli() {
  const projectArg = process.argv.find((arg) => arg.startsWith("--project="))?.slice("--project=".length) ?? "src";
  const project = PROJECTS[projectArg];
  if (!project) {
    console.error(`[typecheck-baseline] 未知的 --project=${projectArg}（可选 ${Object.keys(PROJECTS).join(" / ")}）`);
    process.exit(2);
  }
  const result = spawnSync(process.execPath, [resolveTsc(), "-p", project.config, "--noEmit", "--pretty", "false"], {
    cwd: appRoot,
    encoding: "utf8",
  });
  if (result.error) {
    console.error(`[typecheck-baseline] 无法执行 tsc：${result.error.message}`);
    process.exit(2);
  }

  const verdict = evaluateBaseline(
    parseTypecheckErrors(`${result.stdout ?? ""}${result.stderr ?? ""}`),
    project.tolerated,
  );

  if (verdict.failed) {
    console.error(`[typecheck-baseline] ${project.label} typecheck 出现未登记的错误：\n`);
    for (const item of verdict.unexpected) {
      console.error(`  ✗ ${item.file}：${item.count} 条（不在豁免名单里）`);
    }
    for (const item of verdict.grown) {
      console.error(
        `  ✗ ${item.file}：${item.count} 条 > 登记的 ${item.allowed} 条（归属 ${item.owner}）`,
      );
    }
    console.error(
      "\n新增错误应直接修掉；确实属于其他团队且暂时无法修，才在此脚本的 TOLERATED/TOLERATED_TEST 里登记" +
        "条数 + 归属团队，并在对应代码处留 `[跨团队遗留 · <团队>]` 注释。",
    );
    process.exit(1);
  }

  console.log(
    `[typecheck-baseline] ${project.label}通过：本团队负责的范围 0 错误；` +
      `${project.tolerated.size} 个其他团队文件共 ${verdict.actualTotal}/${verdict.toleratedTotal} 条已登记豁免。`,
  );

  if (verdict.canTighten) {
    console.log(
      "[typecheck-baseline] 豁免条数已下降（有团队修好了自己的错误）——" +
        "请把 TOLERATED 收紧到当前值，并同步移除对应代码里的 [跨团队遗留] 注释。",
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
