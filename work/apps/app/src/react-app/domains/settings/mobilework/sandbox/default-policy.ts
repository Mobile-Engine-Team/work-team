import type { SandboxPolicy } from "@/app/lib/engine-sandbox";
import { SANDBOX_FIXED_POLICY, toSandboxPolicyInput } from "./rules";

type SandboxPolicyClient = {
  policy: () => Promise<SandboxPolicy>;
  savePolicy: (input: ReturnType<typeof toSandboxPolicyInput>) => Promise<{
    result: "saved" | "failed" | "unknown" | "saved_refresh_failed";
    policy?: SandboxPolicy;
  }>;
};

/**
 * 策略写入串行队列：启动写回默认策略与文件安全页保存共用一条链。
 * 引擎的 savePolicy 是“读当前策略 → 覆盖字段 → 写回”，并发调用会互相覆盖名单。
 */
let policyWriteQueue: Promise<unknown> = Promise.resolve();

export function enqueueSandboxPolicyWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = policyWriteQueue.then(task, task);
  policyWriteQueue = next.catch(() => undefined);
  return next;
}

/** 读回值是否仍是旧的三项配置；只比较固定字段，黑白名单与分操作处置不参与。 */
export function sandboxPolicyNeedsFixedWrite(policy: SandboxPolicy): boolean {
  return (
    policy.controlMode !== SANDBOX_FIXED_POLICY.controlMode
    || policy.approvalTimeoutSeconds !== SANDBOX_FIXED_POLICY.approvalTimeoutSeconds
    || policy.approvalTimeoutDecision !== SANDBOX_FIXED_POLICY.approvalTimeoutDecision
  );
}

const inFlight = new Map<string, Promise<SandboxPolicy | null>>();

/**
 * 把旧的处置模式/审批超时/超时默认决策改写成产品固定值。
 *
 * 每次启动按引擎实例幂等执行：读当前策略，只替换三个固定字段，黑白名单原样带回；
 * 不传 blacklistDispositions，保留用户在文件安全页配置的四键处置。失败返回 null，
 * 由调用方记录并等下次启动/重试，不阻塞设置页或会话。
 */
export function ensureSandboxFixedPolicy(
  client: SandboxPolicyClient,
  instanceId: string,
): Promise<SandboxPolicy | null> {
  if (!instanceId) return Promise.resolve(null);
  const existing = inFlight.get(instanceId);
  if (existing) return existing;
  const task = enqueueSandboxPolicyWrite(async () => {
    const current = await client.policy();
    if (!sandboxPolicyNeedsFixedWrite(current)) return current;
    const result = await client.savePolicy(toSandboxPolicyInput(current));
    if (result.result === "saved" || result.result === "saved_refresh_failed") {
      return result.policy ?? null;
    }
    console.warn("[sandbox] fixed policy write unconfirmed", { instanceId, result: result.result });
    return null;
  }).finally(() => {
    inFlight.delete(instanceId);
  });
  inFlight.set(instanceId, task);
  return task;
}
