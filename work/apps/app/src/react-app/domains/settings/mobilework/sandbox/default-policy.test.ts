import { describe, expect, test } from "bun:test";

import type { SandboxPolicy } from "@/app/lib/engine-sandbox";
import { ensureSandboxFixedPolicy, sandboxPolicyNeedsFixedWrite } from "./default-policy";

function policy(patch: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    os: "CHINAOS",
    controlMode: "AUDIT",
    approvalTimeoutSeconds: 60,
    approvalTimeoutDecision: "ALLOW",
    blacklistDispositions: { read: "pass", write: "approve", delete: "approve", other: "approve" },
    blacklist: [{ path: "/home/alice/.ssh", source: "builtin" }],
    whitelist: [{ path: "/home/alice/cache", source: "server" }],
    ...patch,
  };
}

describe("4.1 固定策略写回", () => {
  test("旧处置模式/超时/默认决策被改写，名单保留，分操作处置不传以免覆盖用户配置", async () => {
    const writes: unknown[] = [];
    const current = policy();
    const client = {
      policy: async () => current,
      savePolicy: async (input: unknown) => {
        writes.push(input);
        return { result: "saved" as const, policy: { ...current, controlMode: "ENFORCE" as const, approvalTimeoutSeconds: 0, approvalTimeoutDecision: "DENY" as const } };
      },
    };
    const result = await ensureSandboxFixedPolicy(client, "instance-old");
    expect(result?.controlMode).toBe("ENFORCE");
    expect(result?.approvalTimeoutSeconds).toBe(0);
    expect(result?.approvalTimeoutDecision).toBe("DENY");
    expect(writes).toHaveLength(1);
    const input = writes[0] as Record<string, unknown>;
    expect(input).toEqual({
      controlMode: "ENFORCE",
      approvalTimeoutSeconds: 0,
      approvalTimeoutDecision: "DENY",
      blacklist: [{ path: "/home/alice/.ssh", source: "builtin" }],
      whitelist: [{ path: "/home/alice/cache", source: "server" }],
    });
    expect("blacklistDispositions" in input).toBe(false);
  });

  test("已经是固定值时不再写策略", async () => {
    let writes = 0;
    const current = policy({ controlMode: "ENFORCE", approvalTimeoutSeconds: 0, approvalTimeoutDecision: "DENY" });
    const result = await ensureSandboxFixedPolicy({
      policy: async () => current,
      savePolicy: async () => {
        writes += 1;
        return { result: "saved" as const, policy: current };
      },
    }, "instance-fixed");
    expect(result).toEqual(current);
    expect(writes).toBe(0);
    expect(sandboxPolicyNeedsFixedWrite(current)).toBe(false);
    expect(sandboxPolicyNeedsFixedWrite(policy())).toBe(true);
  });

  test("同一实例并发调用只写一次", async () => {
    let writes = 0;
    const current = policy();
    const client = {
      policy: async () => current,
      savePolicy: async () => {
        writes += 1;
        return { result: "saved" as const, policy: { ...current, controlMode: "ENFORCE" as const, approvalTimeoutSeconds: 0, approvalTimeoutDecision: "DENY" as const } };
      },
    };
    await Promise.all([
      ensureSandboxFixedPolicy(client, "instance-race"),
      ensureSandboxFixedPolicy(client, "instance-race"),
    ]);
    expect(writes).toBe(1);
  });
});
