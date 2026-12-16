import type { UIMessage } from "ai";

/**
 * part 级引擎事实：生成时刻（速率口径「首 token → 末 token」两端的原始刻度）。
 *
 * 引擎在 text / reasoning part 上给 `time.{start,end}`（该段输出的开始/结束生成时刻）；
 * 工具调用没有 part 级 `time`，时间在 `state.time` 里，其中 `start` 是参数生成完、开始
 * 执行的时刻——也就是该 step「最后一个 token」的时刻（工具执行时段不算生成，
 * `state.time.end` 因此不用）。
 *
 * 两个 part 家族各有自己的元数据载体（text/reasoning 走 `providerMetadata`，动态工具
 * part 走 `callProviderMetadata`），这里统一压成两个扁平数字键。写入只有两处——
 * part-mapper（实时帧）与 usechat-adapter（快照回填），共用 {@link opencodeGenerationTime}；
 * 读取只有一处入口 {@link readOpencodeGenerationTime}，供 usage/token-usage 的速率口径使用。
 */
export type OpencodeGenerationTime = {
  /** 该 part 开始生成的引擎时刻（首个 token）。 */
  generationStartedAt?: number;
  /** 该 part 结束生成的引擎时刻（工具调用为「开始执行」的时刻）。 */
  generationEndedAt?: number;
};

/** 写入口：把引擎的 part 时刻并进 opencode 元数据；无可用时刻时返回空对象。 */
export function opencodeGenerationTime(
  time: { start?: number; end?: number } | undefined,
): OpencodeGenerationTime {
  return {
    ...(isUsableInstant(time?.start) ? { generationStartedAt: time.start } : {}),
    ...(isUsableInstant(time?.end) ? { generationEndedAt: time.end } : {}),
  };
}

/** 读入口：从 UI part 上取生成时刻；缺失的一端为 null。 */
export function readOpencodeGenerationTime(
  part: UIMessage["parts"][number],
): { start: number | null; end: number | null } {
  const opencode = part.type === "dynamic-tool"
    ? readOpencodeRecord(part.callProviderMetadata)
    : readOpencodeRecord("providerMetadata" in part ? part.providerMetadata : undefined);
  return {
    start: readInstant(opencode, "generationStartedAt"),
    end: readInstant(opencode, "generationEndedAt"),
  };
}

function isUsableInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function readOpencodeRecord(carrier: unknown): Record<string, unknown> | null {
  if (!carrier || typeof carrier !== "object") return null;
  const opencode = Reflect.get(carrier, "opencode");
  return opencode && typeof opencode === "object" ? (opencode as Record<string, unknown>) : null;
}

function readInstant(record: Record<string, unknown> | null, key: keyof OpencodeGenerationTime): number | null {
  const value = record?.[key];
  return isUsableInstant(value) ? value : null;
}
