/** @jsxImportSource react */
import * as React from "react";

import { t } from "@/i18n";
import { useLocal } from "@/react-app/kernel/local-provider";

import { pickLoadingTip } from "./loading-tips";

/** 首条延迟：Loading 指示器挂载后 4s 才显示第一条。 */
const LOADING_TIP_FIRST_DELAY_MS = 4_000;
/** 轮换频率：每 10s 换一条。 */
const LOADING_TIP_ROTATE_MS = 10_000;
/** 淡入淡出过渡时长。 */
const LOADING_TIP_FADE_MS = 300;
/** 换字后等待落帧再淡入，保证 opacity 过渡生效。 */
const LOADING_TIP_FADE_REVEAL_DELAY_MS = 50;

/**
 * 加载欢迎语：挂载在会话消息流的活动指示器（AssistantIndicatorMessage）内，
 * loadingText 右侧、分隔符「|」之后轮播（PRD：加载欢迎语）。
 *
 * 计时与 loadingText 独立：thinking→responding 仅换 label 不重挂本组件
 * （AssistantActivityIndicator 为 React.memo），4s/10s 计时不受影响。
 * tip 文案加 aria-hidden，避免外层 role="status" 容器每 10s 触发读屏播报。
 *
 * 关闭入口：鼠标划入状态行（外层 .group）时文案尾部出现「不再显示」，
 * 点击写入 prefs.showLoadingTips=false；重开入口在 设置→个性化。
 */
export function LoadingTip() {
  const { prefs, setPrefs } = useLocal();
  const enabled = prefs.showLoadingTips;
  const tone = prefs.agentTone;
  const [tip, setTip] = React.useState<{ index: number; text: string } | null>(null);
  const [visible, setVisible] = React.useState(false);
  const prevIndexRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timers: number[] = [];

    const swap = (delay: number) => {
      timers.push(
        window.setTimeout(() => {
          if (cancelled) return;
          setVisible(false);
          timers.push(
            window.setTimeout(() => {
              if (cancelled) return;
              const next = pickLoadingTip(tone, prevIndexRef.current);
              prevIndexRef.current = next.index;
              setTip(next);
              timers.push(
                window.setTimeout(() => {
                  if (!cancelled) setVisible(true);
                }, LOADING_TIP_FADE_REVEAL_DELAY_MS),
              );
            }, LOADING_TIP_FADE_MS),
          );
          // 本条完全显示后每 10s 进入下一次轮换。
          swap(LOADING_TIP_FADE_MS + LOADING_TIP_FADE_REVEAL_DELAY_MS + LOADING_TIP_ROTATE_MS);
        }, delay),
      );
    };

    swap(LOADING_TIP_FIRST_DELAY_MS);
    return () => {
      cancelled = true;
      for (const id of timers) window.clearTimeout(id);
    };
  }, [enabled, tone]);

  if (!enabled || !tip) return null;

  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--mw-gray-3)] ml-2 group min-w-[0px]">
      <span
        aria-hidden="true"
        className={`inline-flex min-w-0 items-center gap-4 transition-opacity duration-300 ${visible ? "opacity-100" : "opacity-0"}`}
      >
        <span className="h-[13px] w-[1px] shrink-0 rounded-full bg-[color:var(--mw-gray-7)]"></span>
        <span className="min-w-0 truncate">{tip.text}</span>
      </span>
      <button
        type="button"
        className="hidden shrink-0 cursor-pointer text-[12px] text-[var(--mw-brand)] hover:text-[var(--mw-brand-dark)] group-hover:inline"
        onClick={() => setPrefs((previous) => ({ ...previous, showLoadingTips: false }))}
      >
        {t("session.loading_tip_dismiss")}
      </button>
    </span>
  );
}
