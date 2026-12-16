// 把 MAF 原始响应归一化为 ModerateVerdict，并按处置方式（block/mask/replace）
// 解析出最终应展示的文本。脱敏为纯本地字符串操作，零依赖。

import {
  DecisionType,
  type BlockAction,
  type DecisionTypeValue,
  type ModerateV2Response,
  type ModerateVerdict,
} from "./types";

/** 终稿被拦截后写入引擎消息的正文；渲染门控据此识别已处置的终帧。 */
export const MAF_FINAL_OUTPUT_BLOCKED_TEXT = "当前存在敏感信息，无法继续回答您的问题";

const DECISION_VALUES: readonly DecisionTypeValue[] = [
  DecisionType.PASS,
  DecisionType.BLOCK,
  DecisionType.MARK,
  DecisionType.REPLACE,
  DecisionType.OPTIMIZE,
];

function toDecisionType(value: number | undefined): DecisionTypeValue {
  // 未知/缺省一律按 PASS（放行）处理——降级/失败路径另有 fail-mode 覆盖，
  // 这里只负责忠实反映 MAF 的显式决策。
  const found = DECISION_VALUES.find((v) => v === value);
  return found ?? DecisionType.PASS;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((v) => v.length > 0))];
}

/** 把 MAF 原始响应归一化为 ModerateVerdict。 */
export function toVerdict(resp: ModerateV2Response): ModerateVerdict {
  const result = resp.Result;
  const decisionType = toDecisionType(result.Decision?.DecisionType);

  const risks = result.RiskInfo?.Risks ?? [];
  const hitWords = unique(
    risks.flatMap((risk) => (risk.Matches ?? []).map((m) => m.Word)),
  );
  const labels = unique(
    risks.flatMap((risk) => [risk.Label, risk.Category]),
  );

  const replacement = result.Decision?.DecisionDetail?.ReplaceDetail?.Replacement?.Content;
  const degraded = result.Degraded === true;
  const allowed = decisionType !== DecisionType.BLOCK;

  return {
    decisionType,
    allowed,
    reason: allowed ? undefined : "violation",
    hitWords,
    labels,
    ...(replacement !== undefined && replacement.length > 0 ? { replacement } : {}),
    degraded,
    raw: resp,
  };
}

/** 构造一个降级判定（fail-close/fail-open 时用）。`cause` 区分需要换话术的成因（如配置没拉到）。 */
export function degradedVerdict(
  failMode: "close" | "open",
  cause?: ModerateVerdict["degradedCause"],
): ModerateVerdict {
  const allowed = failMode === "open";
  return {
    decisionType: allowed ? DecisionType.PASS : DecisionType.BLOCK,
    allowed,
    reason: "degraded",
    hitWords: [],
    labels: [],
    degraded: true,
    ...(cause ? { degradedCause: cause } : {}),
  };
}

/** 把文本中命中词的每次出现替换为等长 `*`（按 Unicode 码点计长）。 */
export function maskWords(text: string, words: string[]): string {
  let out = text;
  for (const word of words) {
    if (word.length === 0) continue;
    const stars = "*".repeat(Array.from(word).length);
    out = out.split(word).join(stars);
  }
  return out;
}

/** 处置结果：`text` 为应展示文本；`null` 表示整段拦截（无文本，调用方展示拦截卡）。 */
export interface Disposition {
  text: string | null;
  masked: boolean;
  reason?: ModerateVerdict["reason"];
}

/**
 * 依处置方式把原文解析为最终展示文本。
 *
 * - PASS / MARK：原文（MARK 仅标注，文本不变）。
 * - REPLACE / OPTIMIZE：MAF 主导替换 —— 有 Replacement 用之，否则回退 mask 命中词。
 * - BLOCK：按 action —— `block` 返回 null；`replace` 优先 Replacement；
 *   `mask`（及无 Replacement 的 `replace`）打码命中词。但若无命中词可打码，
 *   一律返回 null：中和不了的内容不能放行（降级判定必然如此）。
 */
export function resolveDisposition(
  original: string,
  verdict: ModerateVerdict,
  action: BlockAction,
): Disposition {
  const { decisionType, replacement, hitWords, reason } = verdict;

  if (decisionType === DecisionType.PASS || decisionType === DecisionType.MARK) {
    return { text: original, masked: false };
  }

  if (decisionType === DecisionType.REPLACE || decisionType === DecisionType.OPTIMIZE) {
    if (replacement !== undefined) return { text: replacement, masked: false, reason };
    return { text: maskWords(original, hitWords), masked: true, reason };
  }

  // BLOCK
  if (action === "block") return { text: null, masked: false, reason };
  if (action === "replace" && replacement !== undefined) {
    return { text: replacement, masked: false, reason };
  }
  // mask/replace 的兜底是「把命中词打码后照常展示」，但没有命中词就打不出码——
  // maskWords(原文, []) 原样返回原文，等于把判了 BLOCK 的内容整段放行。降级判定
  // （MAF 不可用）必然走到这里：它既没有 Matches 也没有 Replacement，于是 fail-close
  // 在输出面形同虚设。真 BLOCK 不带 Matches 时同理。中和不了就整段拦截。
  if (hitWords.length === 0) return { text: null, masked: false, reason };
  return { text: maskWords(original, hitWords), masked: true, reason };
}
