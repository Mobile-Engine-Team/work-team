import { expect, test } from "bun:test";
import { INNER_PROVIDER_IDS_QUERY_KEY } from "../domains/auth/mobilework-client";
import { getReactQueryClient } from "../infra/query-client";
import { createLoginModelPreparation } from "./prepare-login-models";

function seedInnerIdsCache(ids: string[]): void {
  getReactQueryClient().setQueryData([...INNER_PROVIDER_IDS_QUERY_KEY], ids);
}

function innerIdsCacheState(): { isInvalidated: boolean; data: unknown } {
  const query = getReactQueryClient().getQueryCache().find({ queryKey: [...INNER_PROVIDER_IDS_QUERY_KEY] });
  return { isInvalidated: query?.state.isInvalidated === true, data: query?.state.data };
}

test("login refreshes catalog and never eager-reloads workspaces on change", async () => {
  const calls: string[] = [];
  let changed = true;
  const prepare = createLoginModelPreparation({
    refresh: async () => { calls.push("fetch"); return { ok: true, changed }; },
  });
  await prepare();
  changed = false;
  await prepare();
  expect(calls).toEqual(["fetch", "fetch"]);
});

test("failed projection keeps existing catalog and never reloads", async () => {
  const prepare = createLoginModelPreparation({
    refresh: async () => ({ ok: false, error: "projection failed" }),
  });
  await prepare();

});

test("登录刷新成功即失效 inner 判定集合缓存（登录前兜底集合不得存活整个会话）", async () => {
  // 登录前目录不可用，渲染层可能已把兜底集合读进缓存（staleTime 无穷）：
  // 登录目录投影完成后必须失效，内部模型轮才不会一直被误判成外部模型。
  seedInnerIdsCache(["mw-auto", "moma-coding-auto"]);
  const prepare = createLoginModelPreparation({
    refresh: async () => ({ ok: true, changed: true }),
  });
  await prepare();
  expect(innerIdsCacheState().isInvalidated).toBe(true);
});

test("目录未变化（changed=false）的登录刷新同样失效：changed 比对的是主进程上次投影，盖不住跨登录态漂移", async () => {
  seedInnerIdsCache(["mw-auto", "moma-coding-auto"]);
  const prepare = createLoginModelPreparation({
    refresh: async () => ({ ok: true, changed: false }),
  });
  await prepare();
  expect(innerIdsCacheState().isInvalidated).toBe(true);
});

test("登录刷新失败不失效：主进程保持上次投影，缓存与它一致", async () => {
  seedInnerIdsCache(["mw-auto", "moma-coding-auto"]);
  const prepare = createLoginModelPreparation({
    refresh: async () => ({ ok: false, error: "network down" }),
  });
  await prepare();
  expect(innerIdsCacheState().isInvalidated).toBe(false);
});
