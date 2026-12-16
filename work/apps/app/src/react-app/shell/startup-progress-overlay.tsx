/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { AUTH_BRAND_MARK_SRC, PRODUCT_NAME } from "./brand";
import {
  activeProgressOverlayStepIndex,
  deriveProgressOverlaySteps,
  type ProgressOverlayState,
} from "./progress-overlay-model";

const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/** 标题渐变(高保真:linear-gradient(100deg, #1794FF 33%, #39CCFD 64%))。 */
const TITLE_GRADIENT = "linear-gradient(100deg, #1794FF 33%, #39CCFD 64%)";
/** 进度条/步骤文案渐变(高保真:linear-gradient(110deg, #1794FF 33%, #39CCFD 65%))。 */
const PROGRESS_GRADIENT = "linear-gradient(110deg, #1794FF 33%, #39CCFD 65%)";
/** 进度条未完成段轨道色(高保真 paint_133:04893)。 */
const TRACK_COLOR = "rgba(0, 134, 172, 0.13)";

const gradientTextStyle = (gradient: string) =>
  ({
    background: gradient,
    WebkitBackgroundClip: "text",
    WebkitTextFillColor: "transparent",
    backgroundClip: "text",
  }) as const;

/**
 * 登录后的启动加载页 —— 对齐 MasterGo「登录-加载页」高保真 (UI47M1AD):
 * 白底 + 顶部 aurora 背景图(与登录页同源)、左上角品牌标识、中央插画、
 * 渐变标题「正在准备 MobileWork」、分段式进度条 + 「第 X/4 步：xxx…」渐变步骤文案。
 *
 * 与 BrandProgressOverlay 的区别:这是整屏品牌加载页(首启/登录后初始化专用),
 * BrandProgressOverlay 仍是会话内首条消息等场景的紧凑进度浮层。
 */
export function StartupProgressOverlay({ state }: { state: ProgressOverlayState }) {
  const [actionPending, setActionPending] = useState(false);
  const focusRef = useRef<HTMLButtonElement | null>(null);
  const steps = deriveProgressOverlaySteps(state);
  const activeIndex = activeProgressOverlayStepIndex(state);
  const active = state.steps[activeIndex];
  const stepText = t("progress.startup.step_count", {
    current: activeIndex + 1,
    total: state.steps.length,
    step: active?.label ?? state.title,
  });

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
      data-testid="boot-overlay"
      className="fixed inset-0 z-[1000] overflow-hidden bg-white"
      role={state.status === "error" ? "alert" : "status"}
      aria-live={state.status === "error" ? "assertive" : "polite"}
      aria-busy={state.status === "running"}
    >
      {/* Aurora 背景图(huaban-6687160687,与登录页同一素材) */}
      <div
        className="pointer-events-none absolute inset-0 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: `url("${ASSET_BASE}login-bg.png")` }}
      />
      {/* 中央径向光晕(矩形 12909) */}
      <div
        className="pointer-events-none absolute left-1/2 top-1/2 h-[92vh] w-[110vh] -translate-x-1/2 -translate-y-1/2"
        style={{
          background:
            "radial-gradient(37% 37% at 50% 62%, rgba(217, 240, 255, 0.9) 0%, rgba(205, 238, 255, 0) 100%)",
        }}
      />
      {/* 登录页与启动页共用左上角品牌标识。 */}
      <img
        src={AUTH_BRAND_MARK_SRC}
        alt={PRODUCT_NAME}
        className="pointer-events-none absolute left-10 top-12 h-8 w-auto object-contain"
      />

      {/* 中央内容:插画 + 标题 + 进度(设计稿垂直节奏 314 / 691 / 765) */}
      <div className="relative flex h-full flex-col items-center justify-center px-6">
        <img
          src={`${ASSET_BASE}boot-illustration.png`}
          alt=""
          aria-hidden
          className="pointer-events-none w-[min(522px,60vw)] object-contain"
        />
        <h1
          className="mt-5 text-center text-[40px] font-bold leading-[44px] tracking-[0.02em]"
          style={gradientTextStyle(TITLE_GRADIENT)}
        >
          {state.status === "error" ? state.errorTitle : state.title}
        </h1>

        {state.status === "error" ? (
          <>
            <p className="mt-4 max-w-[520px] text-center text-[15px] leading-[24px] text-[#3D3D3D]">
              {state.errorMessage}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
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
          </>
        ) : (
          <div className="mt-9 flex items-center gap-[13px]">
            {/* 分段进度条:完成/进行段用渐变填充,未完成段用浅蓝轨道色 */}
            <div
              className="grid h-2 w-[275px] gap-1.5"
              style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
              role="progressbar"
              aria-label={stepText}
              aria-valuetext={stepText}
            >
              {steps.map((step) => (
                <div
                  key={step.id}
                  className="relative overflow-hidden rounded-full"
                  style={{ background: TRACK_COLOR }}
                >
                  {step.status === "complete" ? (
                    <div className="absolute inset-0" style={{ background: PROGRESS_GRADIENT }} />
                  ) : step.status === "active" ? (
                    <div
                      className="animate-progress-shimmer motion-reduce:animate-none absolute inset-y-0 left-0 w-1/2 rounded-full motion-reduce:inset-x-0 motion-reduce:w-full"
                      style={{ background: PROGRESS_GRADIENT }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
            <p
              className="text-[20px] font-medium leading-[28px]"
              style={gradientTextStyle(PROGRESS_GRADIENT)}
            >
              {stepText}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
