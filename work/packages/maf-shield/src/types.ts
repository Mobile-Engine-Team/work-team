// MAF (大模型应用防火墙 / llm_shield) V2 审核接口的 TS 类型。
//
// 字段名严格匹配服务端 wire JSON（PascalCase），直接对齐 golang SDK 的
// json tag（见 llm_shield_mod_v2.go）——不做 Python pydantic 那层 alias 映射。
// 我们只接入 V2 `POST /v2/moderate` 的审核子集，不含 generate。

/** 送检内容类型。 */
export const ContentType = {
  TEXT: 1,
  AUDIO: 2,
  IMAGE: 3,
  VIDEO: 4,
  FILE: 5,
} as const;
export type ContentTypeValue = (typeof ContentType)[keyof typeof ContentType];

/** MAF 决策类型。 */
export const DecisionType = {
  PASS: 1,
  BLOCK: 2,
  MARK: 3,
  REPLACE: 4,
  OPTIMIZE: 5,
} as const;
export type DecisionTypeValue = (typeof DecisionType)[keyof typeof DecisionType];

/** 命中词来源。 */
export const MatchSource = {
  UNKNOWN: 0,
  GLOBAL_CONTENTLIB: 1,
  ADMIN_CONTENTLIB: 2,
  USER_CONTENTLIB: 3,
} as const;
export type MatchSourceValue = (typeof MatchSource)[keyof typeof MatchSource];

/** 流式送检标记：0 一次性，1 流式进行中，2 流式最后一片。 */
export const UseStream = {
  NONE: 0,
  STREAMING: 1,
  LAST: 2,
} as const;
export type UseStreamValue = (typeof UseStream)[keyof typeof UseStream];

export interface MultiPart {
  Content: string;
  ContentType: number;
}

export interface FunctionCall {
  Name: string;
  Arguments: string;
}

export interface ToolCall {
  ID: string;
  Type: string;
  Function?: FunctionCall;
}

export interface MessageV2 {
  /** user | assistant | system | tool */
  Role: string;
  Content: string;
  ContentType: number;
  MultiPart?: MultiPart[];
  ToolCallID?: string;
  ToolCall?: ToolCall[];
}

export interface ModerateV2Request {
  Message: MessageV2;
  /** 绑定流式送检会话；首片为空，服务端返回后续用。 */
  MsgID?: string;
  UseStream?: number;
  /** 场景 / 资产 AppID。 */
  Scene?: string;
  History?: MessageV2[];
  Extensions?: Record<string, string>;
}

export interface RiskMatchV2 {
  Word: string;
  Action?: number;
  Source?: number;
  RuleID?: string;
}

export interface RiskV2 {
  Category: string;
  Label: string;
  Prob?: number;
  Matches?: RiskMatchV2[];
}

export interface RiskInfoV2 {
  Risks?: RiskV2[];
}

export interface PermitMatchV2 {
  Word: string;
  Action?: number;
  Source?: number;
  RuleID?: string;
}

export interface PermitV2 {
  Category: string;
  Label: string;
  Prob?: number;
  Matches?: PermitMatchV2[];
}

export interface PermitInfoV2 {
  Permits?: PermitV2[];
}

export interface ReplaceDetailV2 {
  Replacement?: MessageV2;
}

export interface DecisionDetailV2 {
  BlockDetail?: Record<string, never>;
  ReplaceDetail?: ReplaceDetailV2;
}

export interface DecisionV2 {
  DecisionType: number;
  DecisionDetail?: DecisionDetailV2;
  DecisionStrategyID?: string;
  HitStrategyIDs?: string[];
}

export interface ModerateV2Result {
  MsgID: string;
  RiskInfo?: RiskInfoV2;
  Decision?: DecisionV2;
  PermitInfo?: PermitInfoV2;
  ContentInfo?: string;
  Degraded?: boolean;
  DegradeReason?: string;
}

export interface MafError {
  Code: string;
  Message: string;
}

export interface ResponseMetadata {
  Error: MafError;
  RequestId: string;
}

export interface ModerateV2Response {
  ResponseMetadata: ResponseMetadata;
  Result: ModerateV2Result;
}

// ————————————————————————————————————————————————————————————————
// 归一化后的判定结果（供上层渲染层 / 插件消费，屏蔽 wire 细节）。
// ————————————————————————————————————————————————————————————————

/** 检测面。 */
export type ModerateFacet = "input" | "output" | "reasoning" | "tool";

/**
 * 命中处置方式：
 * - `block`   命中整段拦截（仅提示，无文本）
 * - `mask`    保留原文，命中词打等长 `*`
 * - `replace` 优先用 MAF 的 Replacement 文本，无则回退 `mask`
 */
export type BlockAction = "block" | "mask" | "replace";

/** 拦截来源，用于区分「真违规」与「服务不可用降级」，避免误导用户。 */
export type ModerateReason = "violation" | "degraded";

/** 归一化判定。 */
export interface ModerateVerdict {
  decisionType: DecisionTypeValue;
  /** 是否放行（PASS/MARK/REPLACE/OPTIMIZE 为 true；BLOCK 为 false）。 */
  allowed: boolean;
  /** 命中/降级时的原因；PASS 时为 undefined。 */
  reason?: ModerateReason;
  /** 命中词（去重）。 */
  hitWords: string[];
  /** 风险标签（Category/Label，去重）。 */
  labels: string[];
  /** MAF 提供的替换文本（若有）。 */
  replacement?: string;
  /** MAF 是否降级。 */
  degraded: boolean;
  /**
   * 降级成因（仅 `reason === "degraded"` 时有值）。
   *
   * `config-unavailable` = 云端配置没拉到（宿主侧已重试过），调用方要换一句
   * 面向用户的话术；缺省 = 普通传输失败（超时/网络/非 200）。
   */
  degradedCause?: "config-unavailable";
  /** 原始响应，便于调试/审计。 */
  raw?: ModerateV2Response;
}
