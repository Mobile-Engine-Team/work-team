import { describe, expect, it } from "bun:test";

import {
  rememberModelSwitch,
  seedSessionModelRegistryFromMemory,
  SESSION_LAST_MODEL_LIMIT,
} from "./model-switch-memory";
import { applySessionModelSnapshot } from "./session-model-snapshot";
import type { LocalPreferences } from "../../kernel/local-provider";

const AUTO = { providerID: "mw-auto", modelID: "auto" };
const KIMI = { providerID: "kimi", modelID: "kimi.5" };
const GLM = { providerID: "glm", modelID: "glm-5" };

function initialPrefs(): LocalPreferences {
  return {
    showThinking: true,
    modelVariant: null,
    defaultModel: null,
    workspaceModelById: {},
    lastSwitchedModel: null,
    sessionLastModelByKey: {},
    releaseChannel: "stable",
    featureFlags: { microsandboxCreateSandbox: true },
    hasCompletedOnboarding: false,
    analyticsEnabled: true,
    scratchFolderPath: null,
    sendMessageShortcut: "enter",
    newTaskShortcut: "mod+n",
    defaultExecutionMode: "local",
    sandboxEnabled: true,
    agentTone: "concise",
    customInstruction: "",
    tradingConcurrencyCap: 2,
    homeSceneOrder: [],
    pluginSecurityScanEnabled: true,
    uploadDiagnosticsEnabled: true,
    taskLogRetentionDays: 90,
    showLoadingTips: true,
  };
}

function collectUpdates(): {
  updates: LocalPreferences[];
  setPrefs: (updater: (previous: LocalPreferences) => LocalPreferences) => void;
} {
  const updates: LocalPreferences[] = [];
  return {
    updates,
    setPrefs: (updater) => {
      updates.push(updater(updates.at(-1) ?? initialPrefs()));
    },
  };
}

describe("rememberModelSwitch", () => {
  it("writes the user-level memory on a draft switch without a session key", () => {
    const harness = collectUpdates();
    rememberModelSwitch({ setPrefs: harness.setPrefs, model: KIMI });
    expect(harness.updates).toHaveLength(1);
    expect(harness.updates[0].lastSwitchedModel?.providerID).toBe("kimi");
    expect(harness.updates[0].lastSwitchedModel?.modelID).toBe("kimi.5");
    expect(typeof harness.updates[0].lastSwitchedModel?.switchedAt).toBe("number");
    expect(harness.updates[0].sessionLastModelByKey).toEqual({});
  });

  it("writes both user-level and session-level memory on a session switch", () => {
    const harness = collectUpdates();
    rememberModelSwitch({ setPrefs: harness.setPrefs, model: GLM, sessionKey: "ws::ses_1" });
    const next = harness.updates[0];
    expect(next.lastSwitchedModel?.modelID).toBe("glm-5");
    expect(next.sessionLastModelByKey["ws::ses_1"]?.modelID).toBe("glm-5");
  });

  it("ignores blank model identities", () => {
    const harness = collectUpdates();
    rememberModelSwitch({ setPrefs: harness.setPrefs, model: { providerID: "  ", modelID: "x" } });
    expect(harness.updates).toHaveLength(0);
  });

  it("remembers Auto switches as-is", () => {
    const harness = collectUpdates();
    rememberModelSwitch({ setPrefs: harness.setPrefs, model: AUTO });
    expect(harness.updates[0].lastSwitchedModel?.providerID).toBe("mw-auto");
    expect(harness.updates[0].lastSwitchedModel?.modelID).toBe("auto");
  });

  it("evicts the oldest session entries beyond the LRU limit", () => {
    const harness = collectUpdates();
    for (let index = 0; index <= SESSION_LAST_MODEL_LIMIT; index += 1) {
      rememberModelSwitch({
        setPrefs: harness.setPrefs,
        model: KIMI,
        sessionKey: `ws::ses_${index}`,
      });
    }
    const latest = harness.updates.at(-1);
    expect(latest).toBeDefined();
    const keys = Object.keys(latest?.sessionLastModelByKey ?? {});
    expect(keys).toHaveLength(SESSION_LAST_MODEL_LIMIT);
    expect(keys).not.toContain("ws::ses_0");
    expect(keys).toContain(`ws::ses_${SESSION_LAST_MODEL_LIMIT}`);
  });
});

describe("seedSessionModelRegistryFromMemory", () => {
  it("seeds selectedByKey with the remembered models and leaves observedServerByKey empty", () => {
    const registry = seedSessionModelRegistryFromMemory({
      "ws::ses_1": { ...GLM, switchedAt: 1 },
      "ws::ses_2": { ...KIMI, switchedAt: 2 },
    });
    expect(registry.selectedByKey["ws::ses_1"]).toEqual({
      providerID: "glm",
      modelID: "glm-5",
    });
    expect(registry.selectedByKey["ws::ses_2"]).toEqual({
      providerID: "kimi",
      modelID: "kimi.5",
    });
    expect(registry.observedServerByKey).toEqual({});
  });

  it("makes the engine snapshot yield to the seeded switch", () => {
    // 场景:任务最后发送用的是 kimi,之后用户切换到 glm(未发送)。
    // 启动种子后,引擎快照(kimi)不得覆盖记忆的切换值(glm)。
    let registry = seedSessionModelRegistryFromMemory({
      "ws::ses_1": { ...GLM, switchedAt: 2 },
    });
    registry = applySessionModelSnapshot(registry, "ws::ses_1", KIMI);
    expect(registry.selectedByKey["ws::ses_1"]).toEqual({
      providerID: "glm",
      modelID: "glm-5",
    });
    // 快照本身仍被观察记录,便于后续对比
    expect(registry.observedServerByKey["ws::ses_1"]).toEqual(KIMI);
  });

  it("still accepts snapshots for sessions without a seeded switch", () => {
    let registry = seedSessionModelRegistryFromMemory({
      "ws::ses_1": { ...GLM, switchedAt: 2 },
    });
    registry = applySessionModelSnapshot(registry, "ws::ses_9", KIMI);
    expect(registry.selectedByKey["ws::ses_9"]).toEqual(KIMI);
  });
});
