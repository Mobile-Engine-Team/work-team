/** @jsxImportSource react */
import { useEffect, useRef } from "react";

import { createOpenworkServerClient, type OpenworkEngineRuntimeStatus } from "@/app/lib/openwork-server";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { isDesktopRuntime } from "@/app/utils";
import { resolveOpenworkConnection } from "./openwork-connection";

/**
 * 托管引擎运行时看护：全局右下角动作 toast（与 reload-coordinator 同一浮层形态，
 * 固定 id 去重）。数据源是服务端 `GET /engine/runtime`（唯一事实源 =
 * managed-opencode-supervisor）：
 * - `restarting`：崩溃后自动重拉窗口。正常只要 1–2s，因此短于
 *   `SHOW_RESTARTING_AFTER_MS` 不弹，避免每次自愈都闪一下；持续不恢复才提示进度。
 * - `down`：自动重拉次数已用尽。**这里必须自己提供动作**——reload-coordinator 的
 *   「立即重新加载」走 `/workspace/:id/engine/reload`，只对活引擎 dispose 实例，
 *   进程已死时必 502；本组件调用 `POST /engine/runtime/restart` 让服务端重拉。
 *
 * 恢复不需要本组件搬运状态：引擎回来后渲染层的可用性权威会收到
 * degraded→reachable 恢复事件并自行重武装（见 workspace-runtime-availability）。
 */
const ENGINE_TOAST_ID = "openwork-engine-runtime";
const POLL_READY_MS = 15_000;
const POLL_UNHEALTHY_MS = 3_000;
const SHOW_RESTARTING_AFTER_MS = 5_000;

/** 右下角提示的判定结果（纯函数，副作用在组件里）。 */
export type EngineRuntimeNotice =
  | { kind: "none" }
  | { kind: "restarting"; status: OpenworkEngineRuntimeStatus }
  | { kind: "down"; status: OpenworkEngineRuntimeStatus };

/**
 * 只有两类事实值得打扰用户：重拉窗口**持续**超过 `restartingNoticeAfterMs`
 * （正常自愈 1–2s，不闪），以及自动重试已用尽（`down`，需要手动动作）。
 * 非托管引擎（`managed=false`）与 `ready` 都是 none。
 */
export function classifyEngineRuntimeNotice(input: {
  status: OpenworkEngineRuntimeStatus;
  /** 首次观测到不可用的时间戳；`ready` 时由调用方清成 null。 */
  unhealthySince: number | null;
  now: number;
  restartingNoticeAfterMs?: number;
}): EngineRuntimeNotice {
  const { status } = input;
  if (!status.managed || status.state === "ready") return { kind: "none" };
  if (status.state === "down") return { kind: "down", status };
  const noticeAfterMs = input.restartingNoticeAfterMs ?? SHOW_RESTARTING_AFTER_MS;
  const since = input.unhealthySince ?? input.now;
  return input.now - since >= noticeAfterMs
    ? { kind: "restarting", status }
    : { kind: "none" };
}

export function EngineRuntimeWatcher() {
  /** 「稍后」只在同一轮 down 内生效；恢复或重新进入 down 后再次允许提示。 */
  const dismissedRef = useRef(false);
  const unhealthySinceRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isDesktopRuntime()) return undefined;
    let cancelled = false;
    let timer: number | undefined;

    const dismissToast = () => {
      toast.dismiss(ENGINE_TOAST_ID);
    };

    const showRestartingToast = (status: OpenworkEngineRuntimeStatus) => {
      toast(t("engine_runtime.restarting_title"), {
        id: ENGINE_TOAST_ID,
        description: t("engine_runtime.restarting_description", {
          attempt: status.attempts.used,
          max: status.attempts.max,
        }),
        duration: Number.POSITIVE_INFINITY,
      });
    };

    const showDownToast = (
      client: ReturnType<typeof createOpenworkServerClient>,
      status: OpenworkEngineRuntimeStatus,
      onDismiss: () => void,
    ) => {
      const error = status.lastError?.trim() ?? "";
      toast.error(t("engine_runtime.down_title"), {
        id: ENGINE_TOAST_ID,
        description: error
          ? t("engine_runtime.down_description_with_error", { max: status.attempts.max, error })
          : t("engine_runtime.down_description", { max: status.attempts.max }),
        duration: Number.POSITIVE_INFINITY,
        action: {
          label: t("engine_runtime.restart_now"),
          onClick: () => {
            void client.restartEngineRuntime().catch(() => {
              toast.error(t("engine_runtime.restart_failed"));
            });
          },
        },
        cancel: {
          label: t("engine_runtime.later"),
          onClick: onDismiss,
        },
      });
    };

    const tick = async () => {
      let nextDelayMs = POLL_READY_MS;
      try {
        const { normalizedBaseUrl, resolvedToken, resolvedHostToken } =
          await resolveOpenworkConnection();
        if (!normalizedBaseUrl) throw new Error("engine runtime endpoint unavailable");
        const client = createOpenworkServerClient({
          baseUrl: normalizedBaseUrl,
          token: resolvedToken || undefined,
          hostToken: resolvedHostToken || undefined,
        });
        const status = await client.engineRuntimeStatus();
        if (cancelled) return;
        const notice = classifyEngineRuntimeNotice({
          status,
          unhealthySince: unhealthySinceRef.current,
          now: Date.now(),
        });
        if (notice.kind === "none") {
          unhealthySinceRef.current = null;
          dismissedRef.current = false;
          dismissToast();
          nextDelayMs = status.managed && status.state !== "ready" ? POLL_UNHEALTHY_MS : POLL_READY_MS;
        } else {
          nextDelayMs = POLL_UNHEALTHY_MS;
          unhealthySinceRef.current ??= Date.now();
          if (notice.kind === "down") {
            if (!dismissedRef.current) {
              showDownToast(client, notice.status, () => {
                dismissedRef.current = true;
              });
            }
          } else {
            showRestartingToast(notice.status);
          }
        }
      } catch {
        // 服务端本身不可达（应用启动/重启窗口）：静默，缩短间隔下轮重试。
        nextDelayMs = POLL_UNHEALTHY_MS;
      } finally {
        if (!cancelled) {
          timer = window.setTimeout(() => void tick(), nextDelayMs);
        }
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      dismissToast();
    };
  }, []);

  return null;
}
