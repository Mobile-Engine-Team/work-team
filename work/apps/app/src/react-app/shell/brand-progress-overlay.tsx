/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { BrandMark } from "./brand-mark";
import { AUTH_BRAND_MARK_SRC } from "./brand";
import { PROGRESS_OVERLAY_Z_INDEX } from "./overlay-layers";
import {
  deriveProgressOverlaySteps,
  progressOverlayValueText,
  type ProgressOverlayState,
} from "./progress-overlay-model";

/**
 * 任务准备浮层（首条消息发送、启动登录检查共用）。
 * 品牌标识与侧栏顶部共用同一份横版 MobileWork 标识，并固定在这里 —— 调用方不再各自传资产，
 * 避免同一种加载浮层在不同入口显示不同标识。
 */
export function BrandProgressOverlay({ state }: { state: ProgressOverlayState }) {
  const [actionPending, setActionPending] = useState(false);
  const focusRef = useRef<HTMLButtonElement | null>(null);
  const steps = deriveProgressOverlaySteps(state);
  const active = steps.find((step) => step.status === "active") ?? steps[0];
  const valueText = progressOverlayValueText(state);

  useEffect(() => {
    if (state.status === "error") focusRef.current?.focus();
  }, [state.errorTitle, state.status]);

  const runAction = async (onSelect: () => void | Promise<void>) => {
    if (actionPending) return;
    setActionPending(true);
    try {
      await onSelect();
    } finally {
      setActionPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-dls-surface px-6"
      style={{ zIndex: PROGRESS_OVERLAY_Z_INDEX }}
      role={state.status === "error" ? "alert" : "status"}
      aria-live={state.status === "error" ? "assertive" : "polite"}
      aria-busy={state.status === "running"}
    >
      <div className="flex w-full max-w-[420px] flex-col items-center gap-5 text-center">
        <BrandMark src={AUTH_BRAND_MARK_SRC} className={`h-8 w-auto ${state.status === "error" ? "opacity-70" : ""}`} />
        <div className="space-y-1.5">
          <h1 className="text-base font-medium text-dls-text">
            {state.status === "error" ? state.errorTitle : state.title}
          </h1>
          <p className="text-sm leading-6 text-dls-secondary">
            {state.status === "error" ? state.errorMessage : active?.description}
          </p>
        </div>
        <div
          className="w-full space-y-2"
          role="progressbar"
          aria-label={valueText}
          aria-valuetext={valueText}
        >
          <div
            className="grid h-1.5 gap-1"
            style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
          >
            {steps.map((step) => (
              <div key={step.id} className="relative overflow-hidden rounded-full bg-dls-border">
                <div
                  className={
                    step.status === "complete"
                      ? "absolute inset-0 bg-[color:var(--mw-brand)]"
                      : step.status === "active" && state.status === "running"
                        ? "animate-progress-shimmer motion-reduce:animate-none absolute inset-y-0 left-0 w-1/2 rounded-full bg-[color:var(--mw-brand)] motion-reduce:inset-x-0 motion-reduce:w-full"
                        : ""
                  }
                />
              </div>
            ))}
          </div>
          <p className="text-xs text-dls-secondary">{valueText}</p>
        </div>
        {state.status === "error" ? (
          <div className="flex flex-wrap justify-center gap-2">
            {state.actions.map((action, index) => (
              <Button
                key={action.id}
                ref={index === 0 ? focusRef : undefined}
                variant={action.variant === "primary" ? "default" : "outline"}
                disabled={actionPending}
                onClick={() => void runAction(action.onSelect)}
              >
                {action.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
