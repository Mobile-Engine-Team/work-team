import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { readScoped, writeScoped } from "../src/react-app/domains/auth/mobilework-client";
import { subscribeScopedRegistryWritten } from "../src/react-app/domains/shared/scoped-registry-storage-events";
import { subscribeSkillRegistryChanged } from "../src/react-app/domains/shared/skill-registry-events";
import {
  EXPERT_MANAGER_ENABLE_EXPLANATION,
  confirmExpertManagerRuntimeEnable,
  enableExpertManagerRuntime,
  isExpertManagerRuntimeEnabled,
} from "../src/react-app/domains/experts/expert-manager-runtime";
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

describe("expert manager runtime policy", () => {
  it("requires an installed or enabled override and preserves an explicit disable", async () => {
    expect(await isExpertManagerRuntimeEnabled("account-a")).toBe(false);
    await seedRegistry({
      "mobilework-expert-manager": {
        installed: true,
      },
    });
    expect(await isExpertManagerRuntimeEnabled("account-a")).toBe(true);
    await seedRegistry({
      "mobilework-expert-manager": {
        installed: true,
        enabled: false,
      },
    });
    expect(await isExpertManagerRuntimeEnabled("account-a")).toBe(false);
  });

  it("enables the manager without losing existing registry fields", async () => {
    await seedRegistry({
      "mobilework-expert-manager": {
        installed: false,
        enabled: false,
      },
      "other-skill": {
        installed: true,
        enabled: false,
      },
    });

    await enableExpertManagerRuntime("account-a");

    expect(await readRegistry()).toEqual({
      "mobilework-expert-manager": {
        installed: true,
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

  it("uses the explicit confirmation copy", () => {
    let prompt = "";
    const windowMock = installWindowMock({
      confirm(message: string) {
        prompt = message;
        return true;
      },
    });

    expect(confirmExpertManagerRuntimeEnable()).toBe(true);
    expect(prompt).toBe(EXPERT_MANAGER_ENABLE_EXPLANATION);
    windowMock.restore();
  });
});
