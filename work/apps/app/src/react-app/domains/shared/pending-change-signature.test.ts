import { fetchSkillApplicationState } from "./skill-application-query";
import { afterEach, describe, expect, test } from "bun:test";

import {
  notePendingConfigItemAdded,
  hasTrackedPendingChange,
  pendingChangeSignature,
  resetPendingChangeSignatureForTests,
} from "./pending-change-signature";
import {
  markPendingConfigItem,
  resetPendingConfigItemsForTests,
} from "./pending-config-items-store";

afterEach(() => {
  resetPendingChangeSignatureForTests();
  resetPendingConfigItemsForTests();
});

describe("待生效变更签名（弹窗去重的判据）", () => {
  test("无变更时签名稳定", () => {
    expect(pendingChangeSignature()).toBe(pendingChangeSignature());
  });

  test("新增未生效项 → 签名变化；重复标记同一项 → 不变", () => {
    const before = pendingChangeSignature();
    markPendingConfigItem("mcp", "srv-a");
    const afterAdd = pendingChangeSignature();
    expect(afterAdd).not.toBe(before);

    markPendingConfigItem("mcp", "srv-a");
    expect(pendingChangeSignature()).toBe(afterAdd);

    markPendingConfigItem("agent", "dev-expert");
    expect(pendingChangeSignature()).not.toBe(afterAdd);
  });

  test("技能发布版本和失败集合变化不产生配置重载变更", async () => {
    const first = pendingChangeSignature();
    for (const revision of ["rev-1", "rev-2"]) {
      await fetchSkillApplicationState({ client: { getRuntimeSkillsApplication: async () => ({
        desiredRevision: revision, appliedRevision: null, state: "failed", pendingSkillIds: ["a"],
      }) } });
      expect(pendingChangeSignature()).toBe(first);
      expect(hasTrackedPendingChange()).toBe(false);
    }
  });

  test("读取技能状态不清空或覆盖其他配置的待生效标记", async () => {
    notePendingConfigItemAdded();
    const before = pendingChangeSignature();
    await fetchSkillApplicationState({ client: { getRuntimeSkillsApplication: async () => ({
      desiredRevision: "rev-1", appliedRevision: "rev-1", state: "applied", pendingSkillIds: [],
    }) } });
    expect(pendingChangeSignature()).toBe(before);
    expect(hasTrackedPendingChange()).toBe(true);
    notePendingConfigItemAdded();
    expect(pendingChangeSignature()).not.toBe(before);
  });
});
