import { afterEach, describe, expect, test } from "bun:test";

import { installBridgeMock, type MockHandle } from "@/test/helpers/mock-window";

import { recordSkillUsage } from "./skill-usage";
import { resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";
import type { SkillOverrides } from "./skill-enablement";

/**
 * recordSkillUsage 回归封口：只给「registry 已有条目」的技能记录 lastUsedAt，
 * 不因被引用而凭空造出 registry 条目。skills/registry.json 的读写经 fake IPC 观察。
 */

const REGISTRY_PATH = "skills/registry.json";

type RecordedWrite = { accountId: string; path: string; value: SkillOverrides };

function installHarness(initial: SkillOverrides) {
  let persisted: SkillOverrides = initial;
  const writes: RecordedWrite[] = [];
  const handle: MockHandle = installBridgeMock(async (action, payload) => {
    const request = payload as { accountId?: string; path?: string; value?: unknown };
    if (action === "store:read") return { value: persisted };
    if (action === "store:write") {
      const next = (request.value ?? {}) as SkillOverrides;
      writes.push({ accountId: request.accountId ?? "", path: request.path ?? "", value: next });
      persisted = next;
      return {};
    }
    throw new Error(`unexpected ipc action: ${action}`);
  });
  return { handle, writes };
}

let handle: MockHandle | null = null;

function install(initial: SkillOverrides) {
  const harness = installHarness(initial);
  handle = harness.handle;
  return harness;
}

afterEach(() => {
  handle?.restore();
  handle = null;
  resetScopedRegistryMutationQueuesForTests();
});

describe("recordSkillUsage", () => {
  test("只为 registry 已有技能写 lastUsedAt，未安装 id 不落盘", async () => {
    const { writes } = install({
      "installed-skill": { installed: true },
    });

    await recordSkillUsage("acct-usage-present", ["installed-skill", "never-installed"]);

    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe(REGISTRY_PATH);
    const value = writes[0].value;
    expect(typeof value["installed-skill"]?.lastUsedAt).toBe("number");
    // 从未安装过的 id 不因被引用而凭空写入条目。
    expect("never-installed" in value).toBe(false);
  });

  test("写入前把 legacy 技能 id 归一为 canonical id", async () => {
    const { writes } = install({
      "mobilework-skill-creator": { installed: true },
    });

    await recordSkillUsage("acct-usage-canonical", ["skill-creator", "skill-manager"]);

    expect(writes).toHaveLength(1);
    const value = writes[0].value;
    // 两个 legacy id 归一后去重为同一个 canonical id，只写一次。
    expect(typeof value["mobilework-skill-creator"]?.lastUsedAt).toBe("number");
    expect("skill-creator" in value).toBe(false);
    expect("skill-manager" in value).toBe(false);
  });

  test("accountId 或技能列表为空时不落盘", async () => {
    const { writes } = install({ "installed-skill": { installed: true } });

    await recordSkillUsage("", ["installed-skill"]);
    await recordSkillUsage("acct-usage-noop", []);

    expect(writes).toHaveLength(0);
  });
});
