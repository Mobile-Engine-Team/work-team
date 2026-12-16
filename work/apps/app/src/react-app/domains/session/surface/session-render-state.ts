import type { UIMessage } from "ai";
import { getAutomaticCompactionPart, isCompactionSummaryMessage } from "@/components/chat/utils";

import type { OpenworkSessionSnapshot } from "../../../../app/lib/openwork-server";
import { messageHasRenderableContent } from "../sync/optimistic-user-message";

export function resolveRenderedSessionSnapshot(input: {
  currentSnapshot: OpenworkSessionSnapshot | null | undefined;
  cachedRendered: OpenworkSessionSnapshot | null | undefined;
}) {
  // key={sessionId} 重挂载后组件实例不可能比会话长寿：cachedRendered 只可能是
  // 本会话快照的同会话镜像（query data 短暂缺失时兜底），跨会话标签守卫随之删除。
  return input.currentSnapshot ?? input.cachedRendered ?? null;
}

export function deriveRenderedSessionMessages(input: {
  transcriptState: UIMessage[] | null | undefined;
}) {
  // 只消费已对账的转录。压缩标记和摘要即使没有正文也须保留，供分组识别
  // 内部重放及进行、完成状态；摘要正文仍由分组隐藏，普通空壳仍过滤。
  return (input.transcriptState ?? []).filter(message =>
    getAutomaticCompactionPart(message) !== undefined || isCompactionSummaryMessage(message) || messageHasRenderableContent(message));
}
