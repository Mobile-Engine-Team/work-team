/** @jsxImportSource react */
/**
 * 新手指引第一步「新建任务」— 按 MasterGo 299:51401 / 299:51519 / 299:51521 独立实现。
 * 不与后续步骤共用 NewTaskGuideStep，避免插画/文案区被其它步的布局带偏。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { setDesktopGuideMinimumContentHeight } from "@/app/lib/desktop";
import { cn } from "@/lib/utils";
import {
  HOME_GUIDE_TASK_BODY,
  HOME_GUIDE_TASK_FRAME_SRC,
  HOME_GUIDE_TASK_NEXT,
  HOME_GUIDE_TASK_SHOT_SRC,
  HOME_GUIDE_TASK_TITLE,
  HOME_WELCOME_SKIP,
  HOME_WELCOME_SKIP_BODY,
  HOME_WELCOME_SKIP_CONTINUE,
  HOME_WELCOME_SKIP_MUTE,
  HOME_WELCOME_SKIP_START,
  HOME_WELCOME_SKIP_TITLE,
} from "@/react-app/shell/brand";

function requiredContentHeight(cardTop: number, cardHeight: number, pad = 8): number {
  return Math.ceil(Math.max(0, cardTop) + cardHeight + pad);
}

const WELCOME_FONT = { fontFamily: "var(--mw-font-family-cn)" } as const;
const NEW_TASK_GUIDE_TARGET = "[data-home-guide='new-task']";

/** 白卡 + 左侧三角：稿面编组约含 18px 三角槽。 */
const PANEL_LEFT = 18;
/**
 * 插画区 — MasterGo 299:51519：
 * - 背景「梦幻淡紫天空渐变背景」416×268
 * - 插画不铺满：左 18、上 5、右 8，下贴齐 art 边
 */
const ART_WIDTH = 416;
const ART_HEIGHT = 268;
const SHOT_LEFT = 18;
const SHOT_TOP = 5;
const SHOT_RIGHT = 8;
const SHOT_WIDTH = ART_WIDTH - SHOT_LEFT - SHOT_RIGHT;
const SHOT_HEIGHT = ART_HEIGHT - SHOT_TOP;
/** 文案区白底高 — 矩形约 418×142（与插画同宽取 416）。 */
const BODY_HEIGHT = 142;
const CARD_WIDTH = ART_WIDTH;
const CARD_HEIGHT = ART_HEIGHT + BODY_HEIGHT;
const OUTER_WIDTH = PANEL_LEFT + CARD_WIDTH;
/** 步骤白卡左边框相对「新建任务」按钮右缘的间距（不含三角；三角落在这段 gap 内）。 */
const CARD_LEFT_GAP = 36;
/** 三角相对外层左缘右移，贴近白卡边。 */
const ARROW_LEFT = 7;
const CARD_TOP_OFFSET = -48;
/**
 * 跳过确认相对步骤卡 — MasterGo 1116:011612：
 * 卡底（art y0+268+142）→ 悬浮窗顶间距 14；相对白卡左缘 inset 7。
 */
const SKIP_LEFT_INSET = 7;
const SKIP_TOP_GAP = 14;

/** 步骤卡左侧三角填色。 */
function GuideArrow() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0.86 57 12.14 22" width="13" height="22" aria-hidden className="block">
      <path
        d="M12.52731,58.804407499999996L22,69.999998L0,70L9.4737654,58.8043275C10.27269,57.86019433,11.728436,57.86023247,12.52731,58.804407499999996"
        fill="#F1F7FD"
        transform="matrix(0,1,1,0,-57,57)"
      />
    </svg>
  );
}

function CheckedMark() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path
        d="M3.2 8.2L6.4 11.4L12.8 4.8"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SkipConfirmPopover({
  dontShowAgain,
  onMuteChange,
  onContinue,
  onStart,
}: {
  dontShowAgain: boolean;
  onMuteChange: (next: boolean) => void;
  onContinue: () => void;
  onStart: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="home-guide-task-skip-title"
      aria-describedby="home-guide-task-skip-body"
      className="relative h-[112px] w-[342px] font-[var(--mw-font-family-cn)] outline-none"
    >
      {/* 顶三角用 SVG：旋转方块在顶边右斜易透出卡顶描边黑线。 */}
      <svg
        aria-hidden
        className="pointer-events-none absolute z-10 left-[48px] top-[-6px] block overflow-visible"
        width="16"
        height="8"
        viewBox="0 0 16 8"
      >
        <path d="M1 8 L8 1 L15 8 Z" fill="var(--mw-dialog-surface)" />
        <path
          d="M1 8 L8 1 L15 8"
          fill="none"
          stroke="var(--mw-gray-6)"
          strokeWidth="0.5"
          strokeLinejoin="round"
        />
      </svg>
      {/* MasterGo 1116:011613：342×112，padding 12×16，gap 8，圆角 4，描边 Gray6 0.5 */}
      <div
        className={cn(
          "flex h-full w-full flex-col justify-center gap-2 rounded-[4px] border-[0.5px] border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] px-4 py-3",
          "shadow-[0px_0px_12px_0px_rgba(0,0,0,0.12)]",
        )}
      >
        <p id="home-guide-task-skip-title" className="m-0 text-left text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)]">
          {HOME_WELCOME_SKIP_TITLE}
        </p>
        <p id="home-guide-task-skip-body" className="m-0 text-left text-[12px] leading-5 font-normal text-[var(--mw-gray-3)]">
          {HOME_WELCOME_SKIP_BODY}
        </p>
        <div className="flex h-[30px] items-center gap-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 py-px text-[12px] leading-5 text-[var(--mw-gray-2)]">
            <input
              type="checkbox"
              className="sr-only"
              checked={dontShowAgain}
              onChange={(event) => onMuteChange(event.target.checked)}
            />
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-[2px] border",
                dontShowAgain
                  ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]"
                  : "border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)]",
              )}
            >
              {dontShowAgain ? <CheckedMark /> : null}
            </span>
            {HOME_WELCOME_SKIP_MUTE}
          </label>
          <button
            type="button"
            onClick={onContinue}
            className="h-[30px] w-[93px] shrink-0 rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] text-[14px] leading-[22px] text-[var(--mw-gray-2)]"
          >
            {HOME_WELCOME_SKIP_CONTINUE}
          </button>
          <button
            type="button"
            onClick={onStart}
            className="h-[30px] w-[88px] shrink-0 rounded-[4px] bg-[var(--mw-brand)] text-[14px] leading-[22px] text-white"
          >
            {HOME_WELCOME_SKIP_START}
          </button>
        </div>
      </div>
    </div>
  );
}

export function HomeGuideTaskStep({
  onSkip,
  onNext,
  skipConfirm = null,
}: {
  onSkip: () => void;
  onNext?: () => void;
  skipConfirm?: {
    dontShowAgain: boolean;
    onMuteChange: (next: boolean) => void;
    onContinue: () => void;
    onStart: () => void;
  } | null;
}) {
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const loadedCount = useRef(0);
  const frameRef = useRef<HTMLImageElement>(null);
  const shotRef = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const ready = [frameRef.current, shotRef.current].every(
      (image) => image !== null && image.complete && image.naturalWidth > 0,
    );
    if (ready) setCardReady(true);
  }, []);

  useLayoutEffect(() => {
    const target = document.querySelector(NEW_TASK_GUIDE_TARGET);
    if (!target) {
      setAnchor(null);
      return;
    }
    const measure = () => {
      const rect = target.getBoundingClientRect();
      setAnchor({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const markArt = () => {
    loadedCount.current += 1;
    if (loadedCount.current >= 2) setCardReady(true);
  };

  // 外层含三角槽 PANEL_LEFT，白卡左边 = cardLeft + PANEL_LEFT = anchor.right + CARD_LEFT_GAP。
  const cardLeft = anchor
    ? Math.min(
        anchor.left + anchor.width + CARD_LEFT_GAP - PANEL_LEFT,
        window.innerWidth - (OUTER_WIDTH + 16),
      )
    : 280;
  const cardTop = anchor ? Math.max(8, anchor.top + CARD_TOP_OFFSET) : 48;
  const skipBelowHeight = skipConfirm ? 112 + SKIP_TOP_GAP : 0;

  useEffect(() => {
    if (!anchor) return;
    void setDesktopGuideMinimumContentHeight(
      requiredContentHeight(cardTop, CARD_HEIGHT + skipBelowHeight),
    );
  }, [anchor, cardTop, skipBelowHeight]);
  useEffect(() => () => {
    void setDesktopGuideMinimumContentHeight(null);
  }, []);

  // 高亮洞：与历史实现一致（left-8 / top-9 / +18 / +19，描边 #65B4FE），不改洞口逻辑。
  const hole = anchor
    ? {
        x: anchor.left - 8,
        y: anchor.top - 9,
        width: anchor.width + 18,
        height: anchor.height + 19,
      }
    : null;

  return (
    <div className="fixed inset-0 z-[80]" style={WELCOME_FONT}>
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${window.innerWidth} ${window.innerHeight}`}
        aria-hidden
      >
        <defs>
          <mask id="home-guide-task-hole">
            <rect width="100%" height="100%" fill="white" />
            {hole ? <rect x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx="8" fill="black" /> : null}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="var(--mw-guide-backdrop)" mask="url(#home-guide-task-hole)" />
        {hole ? (
          <rect
            x={hole.x + 1}
            y={hole.y + 1}
            width={hole.width - 2}
            height={hole.height - 2}
            rx="7"
            fill="none"
            stroke="#65B4FE"
            strokeWidth="3"
          />
        ) : null}
      </svg>

      <div
        className="absolute"
        style={{
          width: OUTER_WIDTH,
          height: CARD_HEIGHT,
          left: cardLeft,
          top: cardTop,
          visibility: cardReady ? "visible" : "hidden",
        }}
      >
        <div
          className="absolute overflow-hidden rounded-[10px] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-guide-card-shadow)]"
          style={{ top: 0, left: PANEL_LEFT, width: CARD_WIDTH, height: CARD_HEIGHT }}
        >
          {/* 背景铺满；插画左/上留白，右/下贴边 */}
          <div
            className="relative overflow-hidden rounded-t-[10px] bg-[var(--mw-guide-card-art)]"
            style={{ width: ART_WIDTH, height: ART_HEIGHT }}
          >
            <img
              ref={frameRef}
              src={HOME_GUIDE_TASK_FRAME_SRC}
              alt=""
              aria-hidden
              className="absolute inset-0 h-full w-full object-cover"
              draggable={false}
              onLoad={markArt}
              onError={markArt}
            />
            <img
              ref={shotRef}
              src={HOME_GUIDE_TASK_SHOT_SRC}
              alt=""
              className="absolute object-cover object-top"
              style={{
                left: SHOT_LEFT,
                top: SHOT_TOP,
                width: SHOT_WIDTH,
                height: SHOT_HEIGHT,
              }}
              draggable={false}
              onLoad={markArt}
              onError={markArt}
            />
          </div>

          {/* 文案区 — MasterGo 299:51523：padding 20，标题↔正文 gap 8，文案↔操作 gap 16 */}
          <div
            className="flex flex-col gap-4 bg-[var(--mw-dialog-surface)] px-5 py-5"
            style={{ width: CARD_WIDTH, height: BODY_HEIGHT }}
          >
            <div className="flex flex-col gap-2">
              <div className="flex h-8 items-center text-[18px] leading-[26px] font-medium text-[var(--mw-welcome-title)]">
                {HOME_GUIDE_TASK_TITLE}
              </div>
              <p className="m-0 w-full text-[14px] leading-[22px] font-normal text-[var(--mw-gray-3)]">
                {HOME_GUIDE_TASK_BODY}
              </p>
            </div>
            <div className="flex h-6 items-center gap-6">
              <button
                type="button"
                onClick={onSkip}
                className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-[16px] leading-6 font-normal text-[var(--mw-gray-4)]"
              >
                {HOME_WELCOME_SKIP}
              </button>
              {onNext ? (
                <button
                  type="button"
                  onClick={onNext}
                  className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[16px] leading-6 font-normal text-[var(--mw-brand)]"
                >
                  {HOME_GUIDE_TASK_NEXT}
                </button>
              ) : (
                <span className="shrink-0 text-[16px] leading-6 font-normal text-[var(--mw-brand)]">
                  {HOME_GUIDE_TASK_NEXT}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 左侧三角叠在白卡之上，盖住接壤竖线（同跳过确认框三角压边做法） */}
        <div
          aria-hidden
          className="pointer-events-none absolute z-10 top-[61.5px]"
          style={{ left: ARROW_LEFT }}
        >
          <GuideArrow />
        </div>
      </div>

      {skipConfirm ? (
        <div
          className="absolute z-[81]"
          style={{
            left: cardLeft + PANEL_LEFT + SKIP_LEFT_INSET,
            top: cardTop + CARD_HEIGHT + SKIP_TOP_GAP,
            visibility: cardReady ? "visible" : "hidden",
          }}
        >
          <SkipConfirmPopover
            dontShowAgain={skipConfirm.dontShowAgain}
            onMuteChange={skipConfirm.onMuteChange}
            onContinue={skipConfirm.onContinue}
            onStart={skipConfirm.onStart}
          />
        </div>
      ) : null}
    </div>
  );
}
