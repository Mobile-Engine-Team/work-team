import { afterEach, describe, expect, test } from "bun:test";

import {
  clearPendingConfigItems,
  pendingConfigItemKey,
  resetPendingConfigItemsForTests,
  usePendingConfigItemsStore,
} from "@/react-app/domains/shared/pending-config-items-store";
import {
  EXPERT_PENDING_CONFIG_KIND,
  createDeferredAwareExpertVerifyRuntime,
  expertCatalogPendingIdentity,
  expertPendingConfigIdentities,
  markExpertPendingConfigItems,
  pendingExpertPendingIdentity,
} from "./expert-pending-identity";

afterEach(() => {
  resetPendingConfigItemsForTests();
});

describe("专家未生效身份（写侧标记 / 读侧徽标共用一份清单）", () => {
  test("候选身份按主次去重去空：primaryAgentId → 资产 id → 资产名", () => {
    expect(expertPendingConfigIdentities({
      primaryAgentId: " dev-expert ",
      assetId: "asset-1",
      assetName: "AI Coding",
    })).toEqual(["dev-expert", "asset-1", "AI Coding"]);

    expect(expertPendingConfigIdentities({
      primaryAgentId: null,
      assetId: "asset-1",
      assetName: "asset-1",
    })).toEqual(["asset-1"]);

    expect(expertPendingConfigIdentities({})).toEqual([]);
  });

  test("标记只记主身份；读侧候选包含它，所以列表行一定能命中", () => {
    const source = { primaryAgentId: "dev-expert", assetId: "asset-1", assetName: "AI Coding" };
    markExpertPendingConfigItems(source);

    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey(EXPERT_PENDING_CONFIG_KIND, "dev-expert"),
    ]);
    expect(expertPendingConfigIdentities(source)).toContain("dev-expert");
  });

  test("缺 primaryAgentId 时退回资产身份，仍可被同一行命中", () => {
    markExpertPendingConfigItems({ assetId: "asset-1", assetName: "AI Coding" });
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey(EXPERT_PENDING_CONFIG_KIND, "asset-1"),
    ]);
  });

  test("没有可用身份时不标记（宁可不标，也不标错）", () => {
    markExpertPendingConfigItems({ primaryAgentId: "  ", assetId: null });
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });

  test("一次重载清空全部（含专家）", () => {
    markExpertPendingConfigItems({ primaryAgentId: "dev-expert" });
    clearPendingConfigItems();
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });
});

describe("召唤/安装的 deferred 标记", () => {
  const entry = {
    assetId: "asset-1",
    assetName: "AI Coding",
    preset: { primaryAgentId: "dev-expert" },
  };

  test("目录行身份与卡片读取同源", () => {
    expect(expertCatalogPendingIdentity(entry)).toEqual({
      primaryAgentId: "dev-expert",
      assetId: "asset-1",
      assetName: "AI Coding",
    });
  });

  test("草稿/发送链路（PendingExpert）与目录卡片身份同源，徽标才一定命中", () => {
    const pending = { agentId: "dev-expert", assetId: "asset-1", name: "AI Coding" };
    expect(pendingExpertPendingIdentity(pending)).toEqual(expertCatalogPendingIdentity(entry));
  });

  test("门禁返回 deferred → 标记未生效；软校验通过 → 不标记", async () => {
    const run = createDeferredAwareExpertVerifyRuntime(
      expertCatalogPendingIdentity(entry),
      async () => ({ deferred: true }),
    );
    expect(await run("/workspace", "dev-expert")).toEqual({ deferred: true });
    expect(usePendingConfigItemsStore.getState().items).toEqual([
      pendingConfigItemKey(EXPERT_PENDING_CONFIG_KIND, "dev-expert"),
    ]);

    clearPendingConfigItems();
    const fresh = createDeferredAwareExpertVerifyRuntime(
      expertCatalogPendingIdentity(entry),
      async () => ({ deferred: false }),
    );
    expect(await fresh("/workspace", "dev-expert")).toEqual({ deferred: false });
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });

  test("校验失败照常上抛，不留下未生效标记", async () => {
    const run = createDeferredAwareExpertVerifyRuntime(
      expertCatalogPendingIdentity(entry),
      async () => {
        throw new Error("引擎 reload 未成功。");
      },
    );
    await expect(run("/workspace", "dev-expert")).rejects.toThrow("引擎 reload 未成功。");
    expect(usePendingConfigItemsStore.getState().items).toEqual([]);
  });
});
