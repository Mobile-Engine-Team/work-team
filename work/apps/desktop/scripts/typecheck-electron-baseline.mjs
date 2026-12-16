#!/usr/bin/env node
/**
 * 主进程（`tsconfig.electron.json`）typecheck 棘轮闸门。
 *
 * 背景：2026-09-03 `24db85aa2` 把这里的 311 个既有错误清零过一次，之后 614 个提交
 * 又漂回两百多条。逐条修是必须的（已经清到 0），但「清零」本身不防复发——
 * 这个闸门只容忍**其他团队负责**的文件，按文件登记条数；出现未登记文件、或已登记
 * 文件条数上涨，立即失败。本团队负责范围内的错误一律直接修，不登记。
 *
 * 与渲染层的 `apps/app/scripts/typecheck-src-baseline.mjs` 同一套判定逻辑（解析 + 棘轮），
 * 只是 project 与白名单不同；改判定逻辑时两处要一起改。
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 其他团队负责的文件，按文件登记容忍条数。键是 `apps/desktop` 下的相对路径。
 *
 * 归属：浏览器团队——嵌入式浏览器的自动化实现与 IPC 用例（`electron/browser/*`、
 * `electron/ipc/browser.test.mjs`）。修复条件：对应团队清掉后同步收紧本表。
 */
export const TOLERATED = new Map([
  ["electron/browser/identity.test.mjs", { count: 2, owner: "浏览器团队" }],
  ["electron/ipc/browser.test.mjs", { count: 7, owner: "浏览器团队" }],
]);

const ERROR_LINE = /^(?<file>[^(]+)\((?<line>\d+),(?<col>\d+)\): error (?<code>TS\d+):/;

/** 从 `tsc --pretty false` 的输出里按文件汇总错误条数（路径按 apps/desktop 归一）。 */
export function parseTypecheckErrors(output) {
  const errorsByFile = new Map();
  for (const rawLine of String(output).split("\n")) {
    const match = ERROR_LINE.exec(rawLine.trim());
    if (!match?.groups) continue;
    const file = match.groups.file.trim().replace(/^(\.\.\/)+desktop\//, "");
    errorsByFile.set(file, (errorsByFile.get(file) ?? 0) + 1);
  }
  return errorsByFile;
}

/** 与渲染层闸门同构的判定：只有未登记文件与条数上涨算失败。 */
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

/** 解析出桌面端所用的 tsc（类型依赖挂在 apps/server 上，与 typecheck:electron 同一来源）。 */
export function resolveTsc() {
  return createRequire(join(desktopRoot, "../server/package.json")).resolve("typescript/bin/tsc");
}

function runCli() {
  const result = spawnSync(process.execPath, [resolveTsc(), "-p", "tsconfig.electron.json", "--noEmit", "--pretty", "false"], {
    cwd: desktopRoot,
    encoding: "utf8",
  });
  if (result.error) {
    console.error(`[typecheck-electron-baseline] 无法执行 tsc：${result.error.message}`);
    process.exit(2);
  }

  const verdict = evaluateBaseline(
    parseTypecheckErrors(`${result.stdout ?? ""}${result.stderr ?? ""}`),
    TOLERATED,
  );

  if (verdict.failed) {
    console.error("[typecheck-electron-baseline] 主进程 typecheck 出现未登记的错误：\n");
    for (const item of verdict.unexpected) {
      console.error(`  ✗ ${item.file}：${item.count} 条（不在豁免名单里）`);
    }
    for (const item of verdict.grown) {
      console.error(`  ✗ ${item.file}：${item.count} 条 > 登记的 ${item.allowed} 条（归属 ${item.owner}）`);
    }
    console.error(
      "\n本团队负责的范围内新增错误应直接修掉；只有确实属于其他团队且暂时无法修的，" +
        "才在本脚本的 TOLERATED 里登记条数 + 归属团队。",
    );
    process.exit(1);
  }

  console.log(
    `[typecheck-electron-baseline] 通过：本团队负责的范围 0 错误；` +
      `${TOLERATED.size} 个其他团队文件共 ${verdict.actualTotal}/${verdict.toleratedTotal} 条已登记豁免。`,
  );
  if (verdict.canTighten) {
    console.log("[typecheck-electron-baseline] 豁免条数已下降——请把 TOLERATED 收紧到当前值。");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
