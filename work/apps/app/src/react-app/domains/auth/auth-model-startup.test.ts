import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("认证成功立即进入主界面，迟到的模型失败不撤销登录", async () => {
  const source = readFileSync(new URL("./auth-provider.tsx", import.meta.url), "utf8");
  const start = source.indexOf("      if (result.ok && result.account) {");
  const end = source.indexOf("        return;", start) + "        return;".length;
  expect(start).toBeGreaterThan(0);
  const body = source.slice(start, end).replace("(error: unknown)", "(error)") + "\n}";
  const states: string[] = [];
  const warnings: unknown[] = [];
  let rejectModels: (reason: Error) => void = () => {};
  const models = new Promise<void>((_resolve, reject) => { rejectModels = reject; });
  const complete = runInNewContext(`result => { ${body} }`, {
    setOidcWaiting() {}, setOidcError() {}, setAccount() {},
    appendLoginAudit() {}, resolveDeviceLabel: () => "test",
    setStatus: (status: string) => states.push(status),
    prepareModels: () => models,
    console: { error: (...args: unknown[]) => warnings.push(args) },
  });
  complete({ ok: true, account: { username: "test" } });
  expect(states).toEqual(["signed-in"]);
  rejectModels(new Error("offline"));
  await Promise.resolve();
  expect(warnings).toHaveLength(1);
  expect(states).toEqual(["signed-in"]);
});
