import { useCallback, useEffect, useRef, useState } from "react";
import type { UIMessage } from "ai";

import type { OpenworkServerClient, OpenworkSessionMessage } from "@/app/lib/openwork-server";
import { getReactQueryClient } from "@/react-app/infra/query-client";

import { ingestHistoricalTranscriptPage } from "../sync/canonical-snapshot-ingestor";
import { transcriptKey } from "../sync/sync-types";
import { deriveRenderedSessionMessages } from "./session-render-state";
import {
  classifyTranscriptHistoryFailure,
  HISTORY_AUTO_WINDOW,
  HISTORY_HARD_WINDOW,
  initialTranscriptHistoryState,
  isShortHistoryPage,
  nextHistoryWindowSize,
  oldestRawMessageCursor,
  selectOlderRawMessages,
  type RawMessageCursor,
  type TranscriptHistoryLoadOutcome,
  type TranscriptHistoryState,
} from "./transcript-history-backfill";

/**
 * 会话历史补全（有界窗口扩展）：
 *
 * 首屏快照只带最新 140 条原始消息；当这一窗被可展示过滤清空时，用既有
 * `GET /sessions/:id/messages?limit=N` 拉一次更大窗口（自动 4096 / 手动上限
 * 16384），只把「严格更早于已加载最旧消息」的部分经 `ingestHistoricalTranscriptPage`
 * 合并（与快照同一条 MAF 遮蔽 / 单调合并 / revert cursor 链路，无生命周期副作用）。
 *
 * 终态由协议事实判定：返回条数 < 请求窗口即历史已穷尽；满页仍无可展示内容进入
 * capped（可能还有更早历史，可手动继续），请求失败按「路由级 404→unsupported /
 * 其它（含业务 404）→可重试」分类，重试会重发失败时的窗口。任何情况下都不把失败
 * 写成 `hasMore=false` 来伪装穷尽。
 *
 * 并发与竞态：同一 hook 实例内共享同一个在飞 Promise（自动 + 手动 single-flight）；
 * 切会话/卸载后旧请求的迟到结果只校验会话身份，不写入新会话；锁在 keyed 的
 * SessionSurface 内，不跨会话共享。
 */
export function useTranscriptHistoryBackfill(input: {
  client: OpenworkServerClient;
  workspaceId: string;
  serverWorkspaceId: string;
  sessionId: string;
  /** 首屏快照原始消息（未过滤）；快照未到或未命中缓存时为 null。 */
  snapshotMessages: OpenworkSessionMessage[] | null;
  /** 首屏窗口大小；快照条数不足它说明整段 transcript 已在缓存里。 */
  initialWindowSize: number;
  /** 引擎 revert 游标；旧窗口越过游标时同样截断。 */
  revertMessageId: string | null;
  /**
   * 是否满足「需要自动补全」：快照成功、原始消息非空、可展示消息为空。
   * 由会话页统一阶段选择器给出，hook 只负责执行一次自动窗口扩展。
   */
  autoEligible: boolean;
}): {
  state: TranscriptHistoryState;
  /** 手动滚顶/继续加载更早历史；返回是否消费了视口锚点。 */
  loadOlder: () => Promise<boolean>;
  /** 失败后重试（保留已加载内容）。 */
  retry: () => Promise<void>;
  /** capped 状态下用户点「继续查找」。 */
  continueSearch: () => Promise<void>;
  /** 当前是否还能手动加载更早历史。 */
  canLoadOlder: boolean;
  /** capped 之后是否还有提升窗口继续查找的空间（已达上限时为 false）。 */
  canContinueSearch: boolean;
  /** 已到本次可加载窗口上限：可能还有更早历史，但本 release 不再继续。 */
  reachedHardLimit: boolean;
} {
  const sessionKey = `${input.workspaceId}:${input.sessionId}`;
  const [state, setState] = useState<TranscriptHistoryState>(() =>
    initialTranscriptHistoryState(input.initialWindowSize));

  const sessionKeyRef = useRef(sessionKey);
  const statusRef = useRef<TranscriptHistoryState>(state);
  const cursorRef = useRef<RawMessageCursor | null>(null);
  const windowRef = useRef(input.initialWindowSize);
  const flightRef = useRef<Promise<TranscriptHistoryLoadOutcome> | null>(null);
  const lastRequestedWindowRef = useRef(input.initialWindowSize);
  const autoAttemptedRef = useRef(false);
  const mountedRef = useRef(true);
  // 补全合并前取最新的 revert 游标：请求在飞期间用户可能执行撤销，合并必须用最新游标。
  // 渲染期同步赋值，避免 passive effect 晚于 fetch 微任务结算导致合并到旧游标。
  const revertMessageIdRef = useRef(input.revertMessageId);
  revertMessageIdRef.current = input.revertMessageId;

  const applyState = useCallback((update: (previous: TranscriptHistoryState) => TranscriptHistoryState) => {
    const next = update(statusRef.current);
    statusRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切会话即重置：游标 / 窗口 / 失败 / 自动补全尝试次数都跟随新会话重新初始化。
  // 同一会话的 StrictMode 二次挂载不清空在飞请求（否则会重复自动补全）。
  useEffect(() => {
    if (sessionKeyRef.current === sessionKey) return;
    sessionKeyRef.current = sessionKey;
    cursorRef.current = null;
    windowRef.current = input.initialWindowSize;
    flightRef.current = null;
    autoAttemptedRef.current = false;
    const reset = initialTranscriptHistoryState(input.initialWindowSize);
    statusRef.current = reset;
    if (mountedRef.current) setState(reset);
  }, [sessionKey, input.initialWindowSize]);

  // 快照到达后初始化游标与穷尽预判（只在未初始化时生效）：
  // 窗口不足 initialWindowSize 说明整段可见历史已在缓存里，直接判定穷尽。
  useEffect(() => {
    const messages = input.snapshotMessages;
    if (!messages || cursorRef.current) return;
    const cursor = oldestRawMessageCursor(messages);
    if (!cursor) return;
    cursorRef.current = cursor;
    const exhausted = messages.length < input.initialWindowSize;
    applyState(previous => ({
      ...previous,
      exhaustion: exhausted ? "exhausted" : "has-more",
      hasSeenRawMessages: messages.length > 0,
    }));
  }, [applyState, input.initialWindowSize, input.snapshotMessages, sessionKey]);

  const readTranscript = useCallback((): UIMessage[] | undefined => {
    return getReactQueryClient().getQueryData<UIMessage[]>(
      transcriptKey(input.workspaceId, input.sessionId),
    );
  }, [input.sessionId, input.workspaceId]);
  const hasRenderableTranscriptContent = useCallback((): boolean => {
    return deriveRenderedSessionMessages({ transcriptState: readTranscript() }).length > 0;
  }, [readTranscript]);

  const executeExpansion = useCallback(async (windowSize: number): Promise<TranscriptHistoryLoadOutcome> => {
    const cursor = cursorRef.current;
    if (!cursor) return { kind: "cancelled" };
    const requestSessionKey = sessionKeyRef.current;
    const isCurrent = () => mountedRef.current && sessionKeyRef.current === requestSessionKey;
    lastRequestedWindowRef.current = windowSize;
    applyState(previous => ({ ...previous, loading: true, failure: "none" }));
    try {
      const page = await input.client.getSessionMessages(
        input.serverWorkspaceId,
        input.sessionId,
        { limit: windowSize },
      );
      if (!isCurrent()) return { kind: "cancelled" };
      const items = page.items;
      const shortPage = isShortHistoryPage(items.length, windowSize);
      const older = selectOlderRawMessages(items, cursor);
      if (older.length === 0) {
        // 满页但取不到严格更早的消息：窗口已到本 release 能读的上限（或游标消息
        // 被引擎隐藏）。推进窗口事实，避免后续继续对同一窗口重复请求。
        windowRef.current = Math.max(windowRef.current, windowSize);
        applyState(previous => ({
          ...previous,
          loading: false,
          failure: "none",
          exhaustion: shortPage ? "exhausted" : previous.exhaustion,
          capped: !shortPage,
          loadedWindow: windowRef.current,
        }));
        return shortPage ? { kind: "exhausted" } : { kind: "capped" };
      }
      const nextCursor = oldestRawMessageCursor(older) ?? cursor;
      cursorRef.current = nextCursor;
      windowRef.current = Math.max(windowRef.current, windowSize);
      ingestHistoricalTranscriptPage({
        queryClient: getReactQueryClient(),
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        rawMessages: older,
        revertMessageId: revertMessageIdRef.current,
      });
      const hasContent = hasRenderableTranscriptContent();
      const outcome: TranscriptHistoryLoadOutcome = hasContent
        ? { kind: "content" }
        : shortPage
          ? { kind: "exhausted" }
          : { kind: "capped" };
      applyState(previous => ({
        ...previous,
        loading: false,
        failure: "none",
        exhaustion: shortPage ? "exhausted" : "has-more",
        capped: outcome.kind === "capped",
        loadedWindow: windowRef.current,
      }));
      return outcome;
    } catch (error) {
      if (!isCurrent()) return { kind: "cancelled" };
      const failure = classifyTranscriptHistoryFailure(error);
      applyState(previous => ({
        ...previous,
        loading: false,
        failure,
        capped: false,
        exhaustion: failure === "unsupported" ? "unsupported" : previous.exhaustion,
      }));
      return { kind: "error", failure };
    }
  }, [
    applyState,
    hasRenderableTranscriptContent,
    input.client,
    input.serverWorkspaceId,
    input.sessionId,
    input.workspaceId,
  ]);

  /** 同一实例内自动/手动共享同一个在飞请求。 */
  const loadWindow = useCallback((windowSize: number): Promise<TranscriptHistoryLoadOutcome> => {
    const inFlight = flightRef.current;
    if (inFlight) return inFlight;
    const request = executeExpansion(windowSize);
    flightRef.current = request;
    const clear = () => {
      if (flightRef.current === request) flightRef.current = null;
    };
    void request.then(clear, clear);
    return request;
  }, [executeExpansion]);

  // 自动补全：每次会话挂载只尝试一次；失败后只能由用户显式重试。
  useEffect(() => {
    if (!input.autoEligible) return;
    if (sessionKeyRef.current !== sessionKey) return;
    if (!cursorRef.current) return;
    if (autoAttemptedRef.current) return;
    autoAttemptedRef.current = true;
    // 快照本身已不足首屏窗口：整段可见历史都在缓存里，无需再拉大窗口。
    if (statusRef.current.exhaustion === "exhausted") return;
    void loadWindow(HISTORY_AUTO_WINDOW);
  }, [input.autoEligible, loadWindow, sessionKey]);

  const loadOlder = useCallback(async (): Promise<boolean> => {
    const inFlight = flightRef.current;
    if (inFlight) {
      await inFlight;
      return false;
    }
    const current = statusRef.current;
    if (current.failure !== "none") return false;
    if (current.exhaustion === "exhausted" || current.exhaustion === "unsupported") return false;
    const nextWindow = nextHistoryWindowSize(current.loadedWindow);
    if (nextWindow === null) {
      applyState(previous => ({ ...previous, capped: true }));
      return false;
    }
    const before = readTranscript()?.length ?? 0;
    const outcome = await loadWindow(nextWindow);
    if (outcome.kind === "cancelled" || outcome.kind === "error") return false;
    // 只有真的并入了更早消息才消费视口锚点；窗口到顶/重复页空转时丢弃锚点，
    // 避免陈旧锚点在下一次转录变化时把视口错误弹跳。
    return (readTranscript()?.length ?? 0) > before;
  }, [applyState, loadWindow, readTranscript]);

  const retry = useCallback(async (): Promise<void> => {
    if (flightRef.current) return;
    applyState(previous => ({
      ...previous,
      failure: "none",
      capped: false,
      exhaustion: previous.exhaustion === "unsupported" ? "unknown" : previous.exhaustion,
    }));
    // 重发失败时的窗口：手动 16384 失败后重试 16384，而不是退回自动窗口。
    const retryWindow = Math.max(HISTORY_AUTO_WINDOW, lastRequestedWindowRef.current);
    await loadWindow(retryWindow);
  }, [applyState, loadWindow]);

  const continueSearch = useCallback(async (): Promise<void> => {
    if (flightRef.current) return;
    applyState(previous => ({ ...previous, failure: "none", capped: false }));
    await loadWindow(HISTORY_HARD_WINDOW);
  }, [applyState, loadWindow]);

  const canLoadOlder = state.failure === "none"
    && state.exhaustion !== "exhausted"
    && state.exhaustion !== "unsupported"
    && nextHistoryWindowSize(state.loadedWindow) !== null;
  const canContinueSearch = state.capped && state.loadedWindow < HISTORY_HARD_WINDOW;
  const reachedHardLimit = state.exhaustion === "has-more" && state.loadedWindow >= HISTORY_HARD_WINDOW;

  return { state, loadOlder, retry, continueSearch, canLoadOlder, canContinueSearch, reachedHardLimit };
}
