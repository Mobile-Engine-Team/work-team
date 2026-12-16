import { useCallback, useEffect, useRef, type RefObject, type UIEventHandler } from "react";

import { getSessionScrollState, useSessionScrollStore, type SessionScrollState } from "./scroll-store";

function readScrollState(sessionId: string | null): SessionScrollState {
  return getSessionScrollState(useSessionScrollStore.getState().sessions, sessionId);
}

function isStickyBottom(sessionId: string | null) {
  return readScrollState(sessionId).mode === "stickyBottom";
}

const EXACT_BOTTOM_GAP_PX = 1;
// Widened from 250ms so a single wheel or trackpad flick isn't missed between
// two rapid programmatic scroll-to-bottom frames during streaming.
const SCROLL_GESTURE_WINDOW_MS = 600;
// Threshold (px) that counts as a meaningful "scroll upward" gesture. Anything
// smaller is treated as anchoring jitter and ignored so we don't trip out of
// sticky bottom mode for pixel-level content growth.
const MANUAL_BROWSE_UPWARD_THRESHOLD_PX = 16;

type SessionScrollControllerOptions = {
  selectedSessionId: string | null;
  renderedMessages: unknown;
  containerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
};

function scrollBottomGap(container: HTMLElement) {
  return container.scrollHeight - (container.scrollTop + container.clientHeight);
}

function isExactlyAtBottom(container: HTMLElement) {
  return scrollBottomGap(container) <= EXACT_BOTTOM_GAP_PX;
}

/** 内容是否溢出可视区（出现滚动条）。容差 1px 避开亚像素。 */
function containerCanScroll(container: HTMLElement) {
  return container.scrollHeight > container.clientHeight + 1;
}

function messageIdForElement(element: HTMLElement) {
  const id = element.getAttribute("data-message-id")?.trim();
  return id && id.length > 0 ? id : null;
}

function latestMessageElement(container: HTMLElement) {
  const messageEls = container.querySelectorAll("[data-message-id]");
  for (let index = messageEls.length - 1; index >= 0; index -= 1) {
    const element = messageEls.item(index);
    if (element instanceof HTMLElement) return element;
  }
  return null;
}

function messageElementById(container: HTMLElement, messageId: string) {
  const messageEls = container.querySelectorAll("[data-message-id]");
  for (const element of messageEls) {
    if (!(element instanceof HTMLElement)) continue;
    if (messageIdForElement(element) === messageId) return element;
  }
  return null;
}

/**
 * 计算目标元素在指定滚动容器内的 scrollTop 值。
 *
 * 用 offsetTop 链（而非 getBoundingClientRect 视口坐标差）计算——
 * offsetTop 是浏览器原生提供的、相对于 offsetParent 内边框的精确像素值，
 * 不受容器绝对定位/亚像素渲染/视口滚动的影响，是滚动置顶最可靠的方案。
 *
 * 遍历目标的 offsetParent 链直到容器：
 *  - 若容器本身就是目标的 offsetParent（消息 DOM 扁平，通常如此），
 *    直接返回 target.offsetTop；
 *  - 若中间有 positioned 祖先，逐级累加 offsetTop，
 *    最终得到目标在滚动内容中的绝对位置。
 *
 * 当链断裂（container 不在 offsetParent 链上——理论上不会发生）时，
 * 回退到 boundingRect + scrollTop 的近似算法。
 */
function getElementScrollTopWithinContainer(container: HTMLElement, target: HTMLElement): number {
  let top = 0;
  let el: HTMLElement | null = target;
  while (el && el !== container) {
    top += el.offsetTop;
    el = el.offsetParent as HTMLElement | null;
  }
  if (el === container) {
    return Math.max(0, Math.round(top));
  }
  // Fallback: container 不在 offsetParent 链上（异常结构），回退到视口坐标差。
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  return Math.max(
    0,
    Math.round(targetRect.top - containerRect.top + container.scrollTop),
  );
}

function latestMessageTopClippedId(container: HTMLElement) {
  const latestMessage = latestMessageElement(container);
  if (!latestMessage) return null;

  const messageId = messageIdForElement(latestMessage);
  if (!messageId) return null;

  const containerRect = container.getBoundingClientRect();
  const latestRect = latestMessage.getBoundingClientRect();
  const lastMessageDoesNotFit = latestRect.height > containerRect.height + 1;
  const startVisible = latestRect.top >= containerRect.top - 1 && latestRect.top <= containerRect.bottom + 1;

  return lastMessageDoesNotFit && !startVisible ? messageId : null;
}

export function useSessionScrollController(
  options: SessionScrollControllerOptions,
) {
  const selectedSessionId = options.selectedSessionId;
  const setStickyBottom = useSessionScrollStore((state) => state.setStickyBottom);
  const setManualScroll = useSessionScrollStore((state) => state.setManualScroll);
  const setTopClippedMessageId = useSessionScrollStore((state) => state.setTopClippedMessageId);
  const setCanScroll = useSessionScrollStore((state) => state.setCanScroll);

  const lastKnownScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const programmaticScrollResetRafARef = useRef<number | undefined>(undefined);
  const programmaticScrollResetRafBRef = useRef<number | undefined>(undefined);
  /** Coalesce ResizeObserver → sticky scrollToBottom into one rAF per frame. */
  const stickyScrollRafRef = useRef<number | undefined>(undefined);
  /** 置顶缓动（scrollMessageToTop）的 rAF 句柄；独立于 stickyScrollRafRef。 */
  const pinScrollRafRef = useRef<number | undefined>(undefined);
  const observedContentHeightRef = useRef(0);
  const lastGestureAtRef = useRef(0);
  const previousSessionIdRef = useRef<string | null>(null);

  const hasScrollGesture = useCallback(
    () => Date.now() - lastGestureAtRef.current < SCROLL_GESTURE_WINDOW_MS,
    [],
  );

  const updateOverflowAnchor = useCallback(() => {
    const container = options.containerRef.current;
    if (!container) return;
    container.style.overflowAnchor = isStickyBottom(selectedSessionId) ? "none" : "auto";
  }, [options.containerRef, selectedSessionId]);

  const markScrollGesture = useCallback(
    (target?: EventTarget | null) => {
      const container = options.containerRef.current;
      if (!container) return;

      const el = target instanceof Element ? target : undefined;
      const nested = el?.closest("[data-scrollable]");
      if (nested && nested !== container) return;

      lastGestureAtRef.current = Date.now();
    },
    [options.containerRef],
  );

  const clearProgrammaticScrollReset = useCallback(() => {
    if (programmaticScrollResetRafARef.current !== undefined) {
      window.cancelAnimationFrame(programmaticScrollResetRafARef.current);
      programmaticScrollResetRafARef.current = undefined;
    }
    if (programmaticScrollResetRafBRef.current !== undefined) {
      window.cancelAnimationFrame(programmaticScrollResetRafBRef.current);
      programmaticScrollResetRafBRef.current = undefined;
    }
  }, []);

  const releaseProgrammaticScrollSoon = useCallback(() => {
    clearProgrammaticScrollReset();
    programmaticScrollResetRafARef.current = window.requestAnimationFrame(() => {
      programmaticScrollResetRafARef.current = undefined;
      programmaticScrollResetRafBRef.current = window.requestAnimationFrame(() => {
        programmaticScrollResetRafBRef.current = undefined;
        programmaticScrollRef.current = false;
      });
    });
  }, [clearProgrammaticScrollReset]);

  const refreshCanScroll = useCallback(() => {
    const container = options.containerRef.current;
    if (!container) {
      setCanScroll(selectedSessionId, false);
      return false;
    }
    const next = containerCanScroll(container);
    setCanScroll(selectedSessionId, next);
    return next;
  }, [options.containerRef, selectedSessionId, setCanScroll]);

  const refreshTopClippedMessage = useCallback(() => {
    const container = options.containerRef.current;
    const nextId = container ? latestMessageTopClippedId(container) : null;
    setTopClippedMessageId(selectedSessionId, nextId);
    refreshCanScroll();
    return nextId;
  }, [options.containerRef, refreshCanScroll, selectedSessionId, setTopClippedMessageId]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = "auto") => {
      const container = options.containerRef.current;
      if (!container) return;

      setStickyBottom(selectedSessionId, null);
      programmaticScrollRef.current = true;

      if (behavior === "smooth") {
        container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
        releaseProgrammaticScrollSoon();
        return;
      }

      container.scrollTop = container.scrollHeight;
      lastKnownScrollTopRef.current = container.scrollTop;
      window.requestAnimationFrame(() => {
        const next = options.containerRef.current;
        if (!next) {
          programmaticScrollRef.current = false;
          return;
        }
        next.scrollTop = next.scrollHeight;
        lastKnownScrollTopRef.current = next.scrollTop;
        refreshTopClippedMessage();
        releaseProgrammaticScrollSoon();
      });
    },
    [options.containerRef, refreshTopClippedMessage, releaseProgrammaticScrollSoon, selectedSessionId, setStickyBottom],
  );

  const saveScrollPosition = useCallback(
    (container: HTMLDivElement) => {
      const nextTopClippedMessageId = latestMessageTopClippedId(container);
      if (isExactlyAtBottom(container)) {
        setStickyBottom(selectedSessionId, nextTopClippedMessageId);
      } else {
        setManualScroll(selectedSessionId, container.scrollTop, nextTopClippedMessageId);
      }
      return nextTopClippedMessageId;
    },
    [selectedSessionId, setManualScroll, setStickyBottom],
  );

  const handleScroll = useCallback<UIEventHandler<HTMLDivElement>>(
    (event) => {
      const container = event.currentTarget;
      const currentTop = container.scrollTop;
      const previousTop = lastKnownScrollTopRef.current;
      const delta = currentTop - previousTop;
      const scrolledUp = delta <= -MANUAL_BROWSE_UPWARD_THRESHOLD_PX;
      const userGestured = hasScrollGesture();

      // If the user scrolls up meaningfully while a programmatic scroll is
      // in flight, abandon the programmatic state and switch to manual browse
      // immediately. Without this the ResizeObserver's auto-scroll during
      // streaming keeps re-anchoring us to the bottom and the user can never
      // actually get away from the tail of the transcript.
      if (programmaticScrollRef.current && (userGestured || scrolledUp)) {
        programmaticScrollRef.current = false;
        clearProgrammaticScrollReset();
        saveScrollPosition(container);
        lastKnownScrollTopRef.current = currentTop;
        return;
      }

      if (programmaticScrollRef.current) {
        lastKnownScrollTopRef.current = currentTop;
        refreshTopClippedMessage();
        return;
      }

      if (!userGestured && !scrolledUp) {
        if (isExactlyAtBottom(container)) {
          setStickyBottom(selectedSessionId, latestMessageTopClippedId(container));
        } else {
          refreshTopClippedMessage();
        }
        lastKnownScrollTopRef.current = currentTop;
        return;
      }

      saveScrollPosition(container);
      lastKnownScrollTopRef.current = currentTop;
    },
    [clearProgrammaticScrollReset, hasScrollGesture, refreshTopClippedMessage, saveScrollPosition, selectedSessionId, setStickyBottom],
  );

  const jumpToLatest = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      scrollToBottom(behavior);
    },
    [scrollToBottom],
  );

  const jumpToStartOfMessage = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      const container = options.containerRef.current;
      if (!container) return;

      // 直接滚到内容顶（scrollTop=0），与浮层「贴顶隐藏跳转到开头」共用同一判据。
      // 不用首条 message 的 scrollIntoView：平滑滚动期间会多次 handleScroll 写中间
      // scrollTop，且终点未必是 0，导致贴顶后仍同时显示两个跳转按钮。
      setManualScroll(selectedSessionId, 0, null);
      programmaticScrollRef.current = true;
      lastKnownScrollTopRef.current = 0;

      if (behavior === "smooth") {
        container.scrollTo({ top: 0, behavior: "smooth" });
        // 平滑滚动时长大于双 rAF；在 scroll 接近顶部时由下方 rAF 轮询收尾。
        const startedAt = Date.now();
        const settle = () => {
          const next = options.containerRef.current;
          if (!next) {
            programmaticScrollRef.current = false;
            return;
          }
          if (next.scrollTop > 1 && Date.now() - startedAt < 800) {
            window.requestAnimationFrame(settle);
            return;
          }
          next.scrollTop = 0;
          lastKnownScrollTopRef.current = 0;
          setManualScroll(selectedSessionId, 0, latestMessageTopClippedId(next));
          releaseProgrammaticScrollSoon();
        };
        window.requestAnimationFrame(settle);
        return;
      }

      container.scrollTop = 0;
      lastKnownScrollTopRef.current = 0;
      setManualScroll(selectedSessionId, 0, latestMessageTopClippedId(container));
      releaseProgrammaticScrollSoon();
    },
    [options.containerRef, releaseProgrammaticScrollSoon, selectedSessionId, setManualScroll],
  );

  /**
   * 把指定消息置顶到可视区域最顶部（用户发送新消息后调用）。
   *
   * 与 scrollToBottom 的差异：
   *  - 滚到的是「目标消息顶部」而非内容底部；内容过短无滚动条时扩展
   *    content min-height 人为制造滚动空间，保证消息始终能被置顶；
   *  - 平滑过渡用手动 rAF easeOutCubic，全程保持 programmaticScrollRef=true
   *    并逐帧同步 lastKnownScrollTop，使 handleScroll 走 programmatic 分支
   *    （不写 store、不误判为用户上滑），避免缓动期间的 store 抖动；
   *  - 切 manual 模式，使流式 ResizeObserver 不再重新吸底、与置顶意图冲突。
   */
  const scrollMessageToTop = useCallback(
    (messageId: string, behavior: ScrollBehavior = "smooth") => {
      const container = options.containerRef.current;
      const content = options.contentRef.current;
      if (!container) return;

      const target = messageElementById(container, messageId);
      if (!target) return;

      // 用 offsetTop 链计算目标在滚动内容中的精确位置，
      // 而非 getBoundingClientRect 视口坐标差——后者在绝对定位/亚像素下会漂移。
      const targetScrollTop = getElementScrollTopWithinContainer(container, target);

      // 内容过短无滚动条时，扩展内容 min-height 制造滚动空间，保证消息始终
      // 能被置顶（需求 #3/#4）。content 是 scrollRef 内层内容容器。
      if (content) {
        const requiredScrollHeight = targetScrollTop + container.clientHeight;
        if (container.scrollHeight < requiredScrollHeight) {
          content.style.minHeight = `${requiredScrollHeight}px`;
        }
      }

      // 切 manual，避免流式 ResizeObserver 重新吸底与置顶冲突。
      setManualScroll(selectedSessionId, targetScrollTop, null);

      // 取消上一次置顶缓动（若有）与挂起的 programmatic 释放。
      if (pinScrollRafRef.current !== undefined) {
        window.cancelAnimationFrame(pinScrollRafRef.current);
        pinScrollRafRef.current = undefined;
      }
      clearProgrammaticScrollReset();
      programmaticScrollRef.current = true;

      if (behavior !== "smooth") {
        container.scrollTop = targetScrollTop;
        lastKnownScrollTopRef.current = container.scrollTop;
        refreshTopClippedMessage();
        releaseProgrammaticScrollSoon();
        return;
      }

      const startTop = container.scrollTop;
      const distance = targetScrollTop - startTop;
      if (Math.abs(distance) < 1) {
        lastKnownScrollTopRef.current = targetScrollTop;
        refreshTopClippedMessage();
        releaseProgrammaticScrollSoon();
        return;
      }
      const duration = 320;
      const startTime = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        // 每帧重算 liveTargetScrollTop：缓动期间上方布局可能变化（ProcessSection
        // 自动折叠、ToolsCollapseToggle 折叠、compaction marker 移除、Markdown
        // 重排、图片/工具卡片异步渲染），target.offsetTop 会随之偏移。固定
        // distance 会让终点偏离真实目标——上方布局缩小则 N > 真实值（向上偏移
        // 内容超出视口顶），上方布局增大则 N < 真实值（向下偏移未到顶）。每帧
        // 重算让缓动跟随布局变化，避免抖动。
        const liveTargetScrollTop = getElementScrollTopWithinContainer(container, target);
        const liveDistance = liveTargetScrollTop - startTop;
        container.scrollTop = startTop + liveDistance * eased;
        lastKnownScrollTopRef.current = container.scrollTop;
        if (t < 1) {
          pinScrollRafRef.current = window.requestAnimationFrame(tick);
        } else {
          pinScrollRafRef.current = undefined;
          // 最终校正兜底：缓动结束的最后一帧与最新 layout 可能仍有 1 帧偏差。
          const finalTarget = getElementScrollTopWithinContainer(container, target);
          if (Math.abs(finalTarget - container.scrollTop) > 1) {
            container.scrollTop = finalTarget;
            lastKnownScrollTopRef.current = container.scrollTop;
          }
          refreshTopClippedMessage();
          releaseProgrammaticScrollSoon();
        }
      };
      pinScrollRafRef.current = window.requestAnimationFrame(tick);
    },
    [
      options.containerRef,
      options.contentRef,
      clearProgrammaticScrollReset,
      selectedSessionId,
      setManualScroll,
      refreshTopClippedMessage,
      releaseProgrammaticScrollSoon,
    ],
  );

  /**
   * 清空 scrollMessageToTop 撑开的 content minHeight。流式结束后调用，
   * 避免短回复（assistant 内容 < minHeight）底部撑开空白残留。
   * 副作用：若 assistant 实际内容 < clientHeight，scrollableDistance 归 0，
   * 浏览器将 scrollTop 夹回 0，用户消息从视窗顶回到自然位置——符合
   * 「消息结束不再强制置顶」语义。若 assistant 内容 ≥ minHeight，min-height
   * 已自动失效，清空只是回收 style 属性、无视觉变化。
   */
  const clearPinExpansion = useCallback(() => {
    const content = options.contentRef.current;
    if (content && content.style.minHeight) {
      content.style.minHeight = "";
    }
  }, [options.contentRef]);

  useEffect(() => {
    updateOverflowAnchor();
    return useSessionScrollStore.subscribe(updateOverflowAnchor);
  }, [updateOverflowAnchor]);

  useEffect(() => {
    const content = options.contentRef.current;
    const container = options.containerRef.current;
    if (!content) return;

    observedContentHeightRef.current = content.offsetHeight;
    const observer = new ResizeObserver(() => {
      const nextContent = options.contentRef.current;
      if (!nextContent) return;

      const nextHeight = nextContent.offsetHeight;
      const previousContentHeight = observedContentHeightRef.current;
      const grew = nextHeight > previousContentHeight + 1;
      observedContentHeightRef.current = nextHeight;

      // Only re-anchor to the bottom when we're already in sticky bottom mode
      // AND the user isn't actively scrolling. If they've touched the wheel,
      // touchpad, or scrollbar in the last SCROLL_GESTURE_WINDOW_MS, treat
      // that as intent to break out of autoscroll and leave their position
      // alone until the next handleScroll tick reclassifies the mode.
      // Coalesce into one rAF — streaming fires many resizes per frame and
      // repeated scrollToBottom fights layout, which reads as vertical shake.
      if (grew && isStickyBottom(selectedSessionId) && !hasScrollGesture()) {
        if (stickyScrollRafRef.current != null) return;
        stickyScrollRafRef.current = window.requestAnimationFrame(() => {
          stickyScrollRafRef.current = undefined;
          if (!isStickyBottom(selectedSessionId) || hasScrollGesture()) return;
          scrollToBottom("auto");
          refreshCanScroll();
        });
        return;
      }

      refreshTopClippedMessage();
    });

    observer.observe(content);
    // 容器自身高度变化（分栏/窗口缩放）也会改变是否出现滚动条。
    if (container) observer.observe(container);
    refreshCanScroll();
    return () => {
      observer.disconnect();
      if (stickyScrollRafRef.current != null) {
        window.cancelAnimationFrame(stickyScrollRafRef.current);
        stickyScrollRafRef.current = undefined;
      }
    };
  }, [
    hasScrollGesture,
    options.containerRef,
    options.contentRef,
    refreshCanScroll,
    refreshTopClippedMessage,
    scrollToBottom,
    selectedSessionId,
  ]);

  useEffect(() => {
    if (selectedSessionId === previousSessionIdRef.current) return;
    previousSessionIdRef.current = selectedSessionId;
    if (!selectedSessionId) return;

    observedContentHeightRef.current = 0;
    lastKnownScrollTopRef.current = 0;
    queueMicrotask(() => {
      const container = options.containerRef.current;
      if (!container) return;

      const savedState = getSessionScrollState(useSessionScrollStore.getState().sessions, selectedSessionId);
      if (savedState.mode === "manual") {
        programmaticScrollRef.current = true;
        container.scrollTop = Math.min(savedState.scrollTop, Math.max(0, container.scrollHeight - container.clientHeight));
        lastKnownScrollTopRef.current = container.scrollTop;
        window.requestAnimationFrame(() => {
          const next = options.containerRef.current;
          if (!next) {
            programmaticScrollRef.current = false;
            return;
          }
          next.scrollTop = Math.min(savedState.scrollTop, Math.max(0, next.scrollHeight - next.clientHeight));
          lastKnownScrollTopRef.current = next.scrollTop;
          saveScrollPosition(next);
          releaseProgrammaticScrollSoon();
        });
        return;
      }

      scrollToBottom("auto");
    });
  }, [options.containerRef, releaseProgrammaticScrollSoon, saveScrollPosition, scrollToBottom, selectedSessionId]);

  useEffect(() => {
    void options.renderedMessages;
    queueMicrotask(refreshTopClippedMessage);
  }, [options.renderedMessages, refreshTopClippedMessage]);

  useEffect(() => {
    return () => {
      clearProgrammaticScrollReset();
      if (pinScrollRafRef.current !== undefined) {
        window.cancelAnimationFrame(pinScrollRafRef.current);
        pinScrollRafRef.current = undefined;
      }
    };
  }, [clearProgrammaticScrollReset]);

  return {
    handleScroll,
    markScrollGesture,
    scrollToBottom,
    jumpToLatest,
    jumpToStartOfMessage,
    scrollMessageToTop,
    clearPinExpansion,
  };
}
