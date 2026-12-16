import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join, sep } from "node:path";
import { test } from "node:test";

test("开发入口默认启用开发模式，保留显式覆盖、空格参数及失败退出码", () => {
  const output = resolve(import.meta.dirname, "../../outputs");
  mkdirSync(output, { recursive: true });
  const root = mkdtempSync(join(output, "dev-env-"));
  try {
    const cli = join(root, "pnpm fixture.mjs");
    writeFileSync(cli, 'console.log(JSON.stringify({ mode: process.env.MOBILEWORK_DEV_MODE, args: process.argv.slice(2) })); process.exitCode = Number(process.env.FIXTURE_EXIT || 0);');
    for (const mode of [undefined, "0", "1"]) {
      const result = spawnSync(process.execPath, [resolve(import.meta.dirname, "../dev-env.mjs"), "exec", "a b"], {
        encoding: "utf8",
        env: { ...process.env, npm_execpath: cli, MOBILEWORK_DEV_MODE: mode, FIXTURE_EXIT: "7" },
      });
      assert.equal(result.status, 7, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { mode: mode ?? "1", args: ["exec", "a b"] });
    }
  } finally {
    assert.ok(root.startsWith(output + sep));
    rmSync(root, { recursive: true, force: true });
  }
});
