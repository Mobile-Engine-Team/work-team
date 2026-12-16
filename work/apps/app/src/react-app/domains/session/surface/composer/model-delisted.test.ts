import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// 全量测试共享模块缓存，已有 Lexical 动态导入循环会污染后续 DOM 用例；
// 独立进程运行真实组件，避免依赖加载顺序改变回归结果。
test("下架模型的编辑、提示、禁发与重选恢复交互", () => {
  const appRoot = fileURLToPath(new URL("../../../../../../", import.meta.url));
  const result = spawnSync(process.execPath, ["test", "./scripts/fixtures/model-delisted.dom.tsx"], {
    cwd: appRoot, encoding: "utf8", timeout: 60_000,
  });
  expect({ status: result.status, error: result.error?.message, output: result.status === 0 ? "" : result.stdout + result.stderr })
    .toEqual({ status: 0, error: undefined, output: "" });
});

test("历史任务和新建任务宿主不再把模型可用性传入编辑器禁用条件", () => {
  for (const path of ["../../chat/new-task-draft.tsx", "../session-surface.tsx"]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const disabled = source.match(/disabled=\{[^}]*\}/g) ?? [];
    expect(disabled.some((value) => value.includes("props.modelUnavailable"))).toBe(false);
    expect(source).toContain("modelUnavailable={");
  }
});
