import { useCallback, useEffect, useRef, useState } from "react";

import type { SandboxPolicy, SandboxPolicyInput, SandboxStatus } from "@/app/lib/engine-sandbox";
import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { isSandboxEffective, isSandboxPlatformSupported, sandboxErrorText } from "@/react-app/domains/shared/sandbox-status";
import {
  restartSandboxEngine,
  waitForSandboxEngineApplied,
} from "@/react-app/domains/shared/sandbox-engine-restart";
import { useEngineClient } from "@/react-app/domains/shared/use-engine-client";
import { ensureSandboxFixedPolicy, enqueueSandboxPolicyWrite } from "./default-policy";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";

export type SandboxSettingsStatus =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "legacy" }
  /** 本机没有沙箱组件（macOS）：整块沙箱设置不展示，也不去读状态。 */
  | { kind: "unavailable" }
  | { kind: "ready"; status: SandboxStatus };

export type SandboxSettingsPolicy =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; policy: SandboxPolicy };

/** 卡片与文件安全子页共用同一份数据与动作，避免两处各取一次状态。 */
export type SandboxSettings = ReturnType<typeof useSandboxSettings>;

/** 沙箱设置区是否展示：旧引擎（404）与本机没有沙箱组件（macOS）都不展示；加载中与读失败展示（给出重试）。 */
export function sandboxSettingsVisible(status: SandboxSettingsStatus): boolean {
  return status.kind !== "legacy" && status.kind !== "unavailable";
}

/**
 * 设置页沙箱卡片的数据与动作：状态读取、策略读取与保存、开关保存。
 * 开关的生效值是引擎进程启动时冻结的；保存后按 `restartRequired` 重启托管引擎，
 * 不要求用户重启整个应用。失败只提示不静默。
 */
export function useSandboxSettings() {
  const client = useEngineClient();
  const [status, setStatus] = useState<SandboxSettingsStatus>({ kind: "loading" });
  const [policy, setPolicy] = useState<SandboxSettingsPolicy>({ kind: "idle" });
  const [policyAttempt, setPolicyAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!client) return;
    // macOS 未接入沙箱：不去读状态（引擎会回 supported=false），整块设置按不展示处理。
    if (!isSandboxPlatformSupported()) {
      setStatus({ kind: "unavailable" });
      return;
    }
    let cancelled = false;
    setStatus({ kind: "loading" });
    void (async () => {
      try {
        const next = await client.sandbox.status();
        if (cancelled) return;
        // 404 判定旧引擎：设置页不渲染本卡片（与会话侧判定同口径）。
        setStatus(next === null ? { kind: "legacy" } : { kind: "ready", status: next });
      } catch {
        if (!cancelled) setStatus({ kind: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  const current = status.kind === "ready" ? status.status : null;
  const policyReadable = isSandboxEffective(current);

  useEffect(() => {
    if (!policyReadable) {
      setPolicy({ kind: "idle" });
      return;
    }
    if (!client) return;
    let cancelled = false;
    // 首次进入可读态与手动重试共用这一份读取；重试只把加载态提前，不另写一遍取数。
    setPolicy((existing) => (existing.kind === "ready" ? existing : { kind: "loading" }));
    void (async () => {
      try {
        const next = await client.sandbox.policy();
        if (!cancelled) setPolicy({ kind: "ready", policy: next });
      } catch {
        if (!cancelled) setPolicy({ kind: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, policyReadable, policyAttempt]);

  /** 读取失败后的重试入口：计数器触发上面的读取 effect 重跑，不做自动轮询。 */
  const reloadPolicy = useCallback(() => {
    setPolicy({ kind: "loading" });
    setPolicyAttempt((value) => value + 1);
  }, []);

  const fixedWriteAttempted = useRef(new Set<string>());

  // 4.1：引擎就绪后把旧的处置模式/审批超时/超时默认决策改写为产品固定值。
  // 与 SandboxProvider 的启动写回共用同一份 in-flight 与写入队列，不会重复写。
  useEffect(() => {
    if (!client || policy.kind !== "ready") return;
    const instanceId = current?.instanceId;
    if (!instanceId || fixedWriteAttempted.current.has(instanceId)) return;
    fixedWriteAttempted.current.add(instanceId);
    void ensureSandboxFixedPolicy(client.sandbox, instanceId)
      .then((next) => {
        if (next) setPolicy({ kind: "ready", policy: next });
      })
      .catch((error: unknown) => {
        fixedWriteAttempted.current.delete(instanceId);
        console.warn("[sandbox] failed to apply fixed policy:", error);
      });
  }, [client, policy, current?.instanceId]);

  /**
   * 保存总开关；需要重启引擎时立即走服务端托管引擎重启，并等新引擎读到新值。
   * 返回是否已保存（确认弹窗据此决定关闭时机）。忙碌任务提示由调用方在保存前完成。
   */
  const saveEnabled = useCallback(async (enabled: boolean): Promise<boolean> => {
    if (!client) return false;
    setBusy(true);
    try {
      const result = await client.sandbox.saveEnabled(enabled);
      const next = await client.sandbox.status().catch(() => null);
      if (next !== null) setStatus({ kind: "ready", status: next });
      if (!result.restartRequired) {
        toast.success(t("sandbox.saved"));
        return true;
      }
      try {
        await restartSandboxEngine();
      } catch {
        toast.error(t("sandbox.restart_failed"));
        return true;
      }
      const applied = await waitForSandboxEngineApplied(client, enabled);
      const refreshed = await client.sandbox.status().catch(() => null);
      if (refreshed !== null) setStatus({ kind: "ready", status: refreshed });
      if (applied) toast.success(t("sandbox.saved_applied"));
      else toast.info(t("sandbox.saved_restart"));
      return true;
    } catch (error) {
      toast.error(sandboxErrorText(error, t("sandbox.failed")));
      return false;
    } finally {
      setBusy(false);
    }
  }, [client]);

  /** 返回是否已确认保存；false 时调用方不要关闭编辑界面（结果未确认或失败）。 */
  const savePolicyInput = useCallback(
    async (input: SandboxPolicyInput): Promise<boolean> => {
      if (!client) return false;
      setBusy(true);
      try {
        const result = await enqueueSandboxPolicyWrite(() => client.sandbox.savePolicy(input));
        if (result.policy) setPolicy({ kind: "ready", policy: result.policy });
        if (result.result !== "saved") {
          toast.error(t(`${KEY}.save_unconfirmed`));
          return false;
        }
        toast.success(t("sandbox.policy_saved"));
        return true;
      } catch (error) {
        toast.error(sandboxErrorText(error, t("sandbox.save_failed")));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  // 沙箱设置区是否展示：旧引擎（404）与本机没有沙箱组件（macOS）都不展示；加载中与读失败展示（给出重试）。
  const visible = sandboxSettingsVisible(status);

  return { client, status, policy, busy, visible, reloadPolicy, saveEnabled, savePolicyInput };
}
