import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { readScoped, writeScoped } from "../src/react-app/domains/auth/mobilework-client";
import { subscribeScopedRegistryWritten } from "../src/react-app/domains/shared/scoped-registry-storage-events";
import { subscribeSkillRegistryChanged } from "../src/react-app/domains/shared/skill-registry-events";
import {
  MOBILEWORK_SKILL_CREATOR_ENABLE_EXPLANATION,
  confirmMobileWorkSkillCreatorRuntimeEnable,
  enableMobileWorkSkillCreatorRuntime,
  isMobileWorkSkillCreatorRegistryEntryEnabled,
  isMobileWorkSkillCreatorRuntimeEnabled,
  prepareMobileWorkSkillCreatorRuntime,
} from "../src/react-app/domains/experts/mobilework-skill-creator-runtime";
import { installLocalStorageMock, installWindowMock, type LocalStorageMockHandle } from "../src/test/helpers/mock-window";

type Registry = Record<string, {
  installed?: boolean;
  enabled?: boolean;
}>;

const REGISTRY_PATH = "skills/registry.json";

// 不再用 mock.module 遮蔽 mobilework-client / 事件模块(进程级遮蔽会泄漏到随后
// 加载的测试文件):readScoped/writeScoped 走真实的 web fallback(localStorage),
// 事件经真实订阅捕获,逐测试安装/还原。
let storageMock: LocalStorageMockHandle;
let scopedNotification = "";
let skillNotification = "";
let unsubscribeScoped: () => void;
let unsubscribeSkill: () => void;

beforeEach(() => {
  storageMock = installLocalStorageMock();
  scopedNotification = "";
  skillNotification = "";
  unsubscribeScoped = subscribeScopedRegistryWritten(({ accountId, path }) => {
    scopedNotification = `${accountId}:${path}`;
  });
  unsubscribeSkill = subscribeSkillRegistryChanged(({ accountId }) => {
    skillNotification = accountId;
  });
});

afterEach(() => {
  unsubscribeScoped();
  unsubscribeSkill();
  storageMock.restore();
});

function seedRegistry(value: Registry): Promise<void> {
  return writeScoped("account-a", REGISTRY_PATH, value);
}

function readRegistry(): Promise<Registry> {
  return readScoped<Registry>("account-a", REGISTRY_PATH, {});
}

describe("MobileWork skill creator runtime", () => {
  test("treats missing and explicitly disabled registry entries as disabled", () => {
    expect(isMobileWorkSkillCreatorRegistryEntryEnabled(undefined)).toBe(false);
    expect(isMobileWorkSkillCreatorRegistryEntryEnabled({ installed: true, enabled: false })).toBe(false);
  });

  test("accepts an explicit enable or an installed entry without an explicit disable", () => {
    expect(isMobileWorkSkillCreatorRegistryEntryEnabled({ enabled: true })).toBe(true);
    expect(isMobileWorkSkillCreatorRegistryEntryEnabled({ installed: true })).toBe(true);
    expect(isMobileWorkSkillCreatorRegistryEntryEnabled({ installed: true, enabled: true })).toBe(true);
  });

  test("cancels before enabling when the user declines", async () => {
    const events: string[] = [];
    expect(await prepareMobileWorkSkillCreatorRuntime({
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return false;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
    })).toBe(false);
    expect(events).toEqual(["confirm"]);
  });

  test("enables a confirmed disabled runtime and verifies the readback", async () => {
    const events: string[] = [];
    let enabled = false;
    expect(await prepareMobileWorkSkillCreatorRuntime({
      runtimeEnabled: async () => enabled,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
        enabled = true;
      },
    })).toBe(true);
    expect(events).toEqual(["confirm", "enable"]);
  });

  test("skips confirmation and enable when the runtime is already enabled", async () => {
    const events: string[] = [];
    expect(await prepareMobileWorkSkillCreatorRuntime({
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
    })).toBe(true);
    expect(events).toEqual([]);
  });

  test("fails closed when enabling cannot be read back", async () => {
    await expect(prepareMobileWorkSkillCreatorRuntime({
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
    })).rejects.toThrow("启用后读回失败");
  });

  test("reads the creator runtime state from the scoped registry", async () => {
    expect(await isMobileWorkSkillCreatorRuntimeEnabled("account-a")).toBe(false);
    await seedRegistry({
      "mobilework-skill-creator": {
        installed: true,
      },
    });
    expect(await isMobileWorkSkillCreatorRuntimeEnabled("account-a")).toBe(true);
  });

  test("enables the creator without losing existing registry fields", async () => {
    await seedRegistry({
      "mobilework-skill-creator": {
        installed: false,
        enabled: false,
      },
      "other-skill": {
        installed: true,
        enabled: false,
      },
    });

    await enableMobileWorkSkillCreatorRuntime("account-a");

    expect(await readRegistry()).toEqual({
      "mobilework-skill-creator": {
        installed: false,
        enabled: true,
      },
      "other-skill": {
        installed: true,
        enabled: false,
      },
    });
    expect(scopedNotification).toBe("account-a:skills/registry.json");
    expect(skillNotification).toBe("account-a");
  });

  test("uses the explicit confirmation copy", () => {
    let prompt = "";
    const windowMock = installWindowMock({
      confirm(message: string) {
        prompt = message;
        return true;
      },
    });

    expect(confirmMobileWorkSkillCreatorRuntimeEnable()).toBe(true);
    expect(prompt).toBe(MOBILEWORK_SKILL_CREATOR_ENABLE_EXPLANATION);
    windowMock.restore();
  });
});
