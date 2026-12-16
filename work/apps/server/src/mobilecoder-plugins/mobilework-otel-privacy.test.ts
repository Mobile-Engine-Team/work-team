import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("真实引擎 OTLP traces/logs 统一脱敏并带 Resource 用户名与手机号", () => {
  const fixture = fileURLToPath(new URL("./fixtures/otel-privacy-probe.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [fixture], { encoding: "utf8", timeout: 15_000 });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("验证通过");
}, 20_000);
