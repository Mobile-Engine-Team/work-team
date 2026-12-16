import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { assertExecutionIdentity, runtimeCommandRequiresIdentity } from "../../../../packages/types/src/execution-identity.mjs";

register("./electron-hooks-for-test.mjs", import.meta.url);
const { createDesktopInvoke } = await import("./index.mjs");

const identity = (accountId, identityGeneration) => Object.freeze({ accountId, authSessionId: `${accountId}-session`, identityGeneration });
const first = identity("A", 1), second = identity("B", 2);
function fixture() {
  const state = { current: first, effects: [], restart: null };
  const handler = createDesktopInvoke({
    workspaceStore: {},
    assertExecutionIdentityCurrent: expected => assertExecutionIdentity(expected, state.current),
    runtimeManager: {
      engineRestart: async () => {
        state.effects.push(state.current);
        await state.restart?.promise;
        return { ok: true };
      },
      runtimeStatus: async () => ({ identity: state.current }),
    },
  });
  state.call = (owner = first) => handler(null, "__executionScoped", { command: "engineRestart", args: [], expectedIdentity: owner });
  state.handler = handler;
  return state;
}

test("旧身份的桌面重启 IPC 到达时不能取得新账号身份", async () => {
  const h = fixture(); h.current = second;
  await assert.rejects(h.call(), { causeCode: "execution_identity_stale" });
  assert.deepEqual(h.effects, []);
});

test("桌面 IPC 在异步 case 分发之间换号，不得继续执行重启", async () => {
  const h = fixture();
  const pending = h.call();
  // 第一簇 await 已开始，运行时簇还没受理：必须保留发送者身份。
  h.current = second;
  await assert.rejects(pending, { causeCode: "execution_identity_stale" });
  assert.deepEqual(h.effects, []);
});

test("同身份已受理重启的旧回执不能回写新账号", { timeout: 5_000 }, async () => {
  const h = fixture(); h.restart = Promise.withResolvers();
  const pending = h.call();
  while (!h.effects.length) await new Promise(resolve => setImmediate(resolve));
  h.current = second; h.restart.resolve();
  await assert.rejects(pending, { causeCode: "execution_identity_stale" });
  assert.deepEqual(h.effects, [first]);
});

test("生产 mutation 不允许省略身份，诊断快照仍可在登录前读取", async () => {
  const h = fixture();
  await assert.rejects(h.handler(null, "engineRestart"), { causeCode: "execution_identity_stale" });
  assert.deepEqual(h.effects, []);
  h.current = null;
  assert.deepEqual(await h.handler(null, "runtimeStatus"), { identity: null });
});

test("会创建进程或改运行时资源的诊断命令纳入同一身份分类", () => {
  for (const command of ["engineStart", "engineStop", "engineRestart", "runtimeBootstrap", "prepareFreshRuntime", "openworkServerRestart", "engineDoctor", "sandboxStop", "sandboxCleanupOpenworkContainers"]) {
    assert.equal(runtimeCommandRequiresIdentity(command), true, command);
  }
  for (const command of ["runtimeStatus", "engineInfo", "openworkServerInfo"]) {
    assert.equal(runtimeCommandRequiresIdentity(command), false, command);
  }
});
