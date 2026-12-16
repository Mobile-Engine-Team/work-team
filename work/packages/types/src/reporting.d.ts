/**
 * MobileWork → 数智员工运营管理平台 数据上报 V1.0 报文类型（唯一事实源）。
 *
 * 字段口径以《数智员工运营管理平台 — 会话与对话日志上报接口文档》V1.0
 * 与 4090《接入规范-字段可获取性核实（V1.0 对接版）》为准：
 * - eventId 不在 V1.0 报文中，本地幂等用 outbox 确定性文件名（对话事件
 *   evt_<turnId> / 会话事件 evt_<sessionId>_created|close / 拦截轮 evt_<msgId>）；
 * - 对话载荷字段平铺在事件项上，不包 conversationList:[payload] 一层；
 * - token 五桶挂 ModelCallDetail（行数字段保留恒 0）；专家对象瘦身四字段；
 * - appType 固定 REPORT_APP_TYPE（不再按代码行派生编码态）。
 * 服务端上报插件与渲染层（MAF 拦截组装）同源 import，禁止手写第二份结构。
 *
 * 本包导出为 .d.ts/.mjs 孪生对（Node 不支持 node_modules 下的类型剥离，
 * 桌面主进程 node --test 直载 .mjs；运行时常量在 reporting.mjs）。
 */

/** 消息终态。stop/timeout 由中止标记区分（用户停止 vs 引擎内部中止）；intercept 为 MAF 拦截轮专用。 */
export type ReportQaStatus = "success" | "fail" | "timeout" | "stop" | "intercept";

/** 专家 / 专家团 / 工具节点的调用终态（与消息 qaStatus 统一映射，不含 intercept）。 */
export type ReportInvokeStatus = "success" | "fail" | "timeout" | "stop";

export type ReportSessionStatus = "active" | "close";
export type ReportEventType = "SESSION_EVENT" | "CONVERSATION_EVENT";
export type ReportToolNodeType = "SKILL" | "MCP";
export type ReportModelSource = "inner" | "outer";

/** 顶层请求对象（batchEventList=[1] 直发，或 [n]≤50 清扫批量的请求体）。 */
export interface ReportRequest {
  platformCode: string;
  businessUnitCode: string;
  userId: string;
  userName: string;
  /** 调用人手机号（§3.1 非必填）：身份源 reportPhone 取得到才写字段。 */
  phone?: string;
  clientIp: string;
  appType: string;
  appVersion: string;
  osSystem: string;
  batchEventList: ReportEventItem[];
}

/**
 * 事件明细项对象：V1.0 平铺结构。SESSION_EVENT 只填 batchSessionList；
 * CONVERSATION_EVENT 只填 sessionId/parentSessionId/sessionName/sessionStatus/
 * conversationList——两类字段互斥，其余不传（3.2 尾注）。
 */
export interface ReportEventItem {
  eventType: ReportEventType;
  batchSessionList?: SessionEventPayload[];
  sessionId?: string;
  /** 子代理对话填主会话 ID；主会话/临时/拦截轮不传。 */
  parentSessionId?: string;
  sessionName?: string;
  sessionStatus?: ReportSessionStatus;
  conversationList?: ConversationDetail[];
}

/** 会话事件载荷：标题字段为 sessionName，sessionType 不传。 */
export interface SessionEventPayload {
  sessionId: string;
  /** 标题未生成时用默认标题，不落裸会话 id。 */
  sessionName: string;
  sessionStatus: ReportSessionStatus;
  /** 子代理会话填主会话 ID；主会话/临时会话不传。 */
  parentSessionId?: string;
}

/** 对话明细对象：token 五桶挂 ModelCallDetail（行数字段恒 0），无 subSessionId 字段。 */
export interface ConversationDetail {
  msgId: string;
  /**
   * 子代理对话挂直接父会话发起委派轮的用户消息 id（引擎 task 工具 part 的
   * state.metadata.sessionId 链接），平台据此按主会话轮次聚组；主会话
   * /临时会话/未登记（task part 丢失或委派失败）不传。与 parentSessionId 同
   * 口径：直接父级，孙会话沿 parentSessionId/parentMsgId 链回溯。
   */
  parentMsgId?: string;
  /** 用户输入文本；子代理对话取子会话首条用户消息。 */
  keyword: string;
  /** assistant 文本 part 全段拼接；中止/错误轮无文本时不传。 */
  response?: string;
  /** 用户消息 time.created，无用户帧时以 assistant created 兜底。 */
  startTime: number;
  /** assistant 消息 time.completed；中止轮用中止标记时间或错误帧时间兜底。 */
  completeTime: number;
  qaStatus: ReportQaStatus;
  /** 任一 SKILL/MCP 工具节点执行即 true；专家不计入。 */
  ifUseTool: boolean;
  modelCallDetailList?: ModelCallDetail[];
  expertList?: ExpertInfo[];
  expertGroupList?: ExpertGroupInfo[];
}

/**
 * 专家/数智员工类型（接口 §3.6 agentType）：1=MobileWork 专家（默认），
 * 2=数智员工。缺省视为 1，报文侧只在数智员工时下发 2。
 */
export type ReportAgentType = 1 | 2;

/**
 * 专家对象：当前对话的扮演专家（expertList 恒一条）。
 * id/name 资产中心登记优先，未登记回退引擎 agent id（msg.mode）。
 */
export interface ExpertInfo {
  expertId: string;
  expertName: string;
  startTime: number;
  completeTime: number;
  invokeStatus: ReportInvokeStatus;
  /** 专家/数智员工类型；数智员工恒为 2，其余缺省（平台按 1 处理）。 */
  agentType?: ReportAgentType;
}

/**
 * 专家团对象：扮演专家所属的专家团（expertGroupList 恒一条，无所属团不传）。id/name 取资产中心登记，未登记回退引擎 agent id。
 */
export interface ExpertGroupInfo {
  expertGroupId: string;
  expertGroupName: string;
  startTime: number;
  completeTime: number;
  invokeStatus: ReportInvokeStatus;
  /** 专家/数智员工类型（接口 §3.7）；数智员工团恒为 2，其余缺省（平台按 1 处理）。 */
  agentType?: ReportAgentType;
}

/**
 * 模型调用明细对象：token 五桶分列，含 providerId/role。
 * modelCallId 为客户端生成的 mcall_<UUID>，生成一次后冻结，重试不变；
 * 网关调用场景由模型代理在请求网关时生成并发 x-model-call-id 头、随捕获
 * 元数据落盘，上报侧复用同值（网关头与报文同源）；无捕获回退随机生成。
 */
export interface ModelCallDetail {
  modelCallId: string;
  msgId: string;
  /** 与外层对话一致：子代理对话填子会话自身 ID。 */
  sessionId: string;
  /** 消息 providerID；智能推荐（mw-auto）映射目标 providerID。 */
  providerId: string;
  /** 两字段同值，均填模型引用 <providerID>/<modelID>。 */
  modelName: string;
  modelId: string;
  startTime: number;
  completeTime: number;
  modelSource: ReportModelSource;
  /** 透传引擎消息 role 字段，实际恒 "assistant"。 */
  role: string;
  /** 引擎 tokens.input（不含 cache）。 */
  inputToken: number;
  /** 引擎 tokens.output（不含 reasoning）。 */
  outputToken: number;
  cacheReadToken: number;
  cacheWriteToken: number;
  reasoningToken: number;
  /** 五桶之和。 */
  totalToken: number;
  /** 行数字段不做统计上报，恒 0（§3.8 字段保留供平台对账）。 */
  acceptedLines: number;
  /** 与 acceptedLines 同值（平台双字段为通用 schema）。 */
  rejectedLines: number;
  toolChainNodes: ToolChainNode[];
}

/** 工具链路节点对象：token 三字段本期不传。 */
export interface ToolChainNode {
  /** 优先 ToolPart.callID（call_ 前缀），没有则用 part.id。 */
  nodeId: string;
  /** 引擎事件流扁平，恒空串。 */
  parentNodeId: string;
  nodeType: ReportToolNodeType;
  /** skill 取 input.name；MCP 用 tool-meta.json 反查资产 id。 */
  nodeCode: string;
  /** 工具名称（联调补充）：SKILL 取技能名（与 nodeCode 同源）；MCP 取引擎工具 id 去掉连接器前缀后的工具名段。 */
  nodeName: string;
  startTime: number;
  completeTime: number;
  invokeStatus: "success" | "fail" | "timeout";
  /** 失败原因（error 态 error 文本）；成功态不填。 */
  invokeDesc?: string;
}

/* ------------------------------------------------------------------ *
 * 线上常量（信封/兜底值）。服务端插件与桌面主进程（MAF 拦截落盘信封）
 * 共用，禁止再写第二份。运行时实现见 reporting.mjs。
 * ------------------------------------------------------------------ */

/** platformCode 固定值（数智员工所属平台系统名称）。 */
export declare const REPORT_PLATFORM_CODE: "mobilework";
/** appType 固定取值（§3.1 枚举 MobileWork；MobileCoder 形态不在本产品线上报）。 */
export declare const REPORT_APP_TYPE: "MobileWork";
/** 引擎侧拿不到的字段统一占位符（字符串字段用；数值字段用 0）。 */
export declare const REPORT_PLACEHOLDER: "N/A";
/** businessUnitCode 预占值（正式编码值待 CMCC，env MW_BUSINESS_UNIT_CODE 可覆盖）。 */
export declare const REPORT_DEFAULT_BUSINESS_UNIT_CODE: "CM052";
/** 会话标题未生成时的默认标题（不落裸会话 id）。 */
export declare const REPORT_DEFAULT_SESSION_TITLE: "新会话";

/**
 * 网关请求头（网关联动上报口径）：x-msg-id 主会话取当前轮用户消息 id、
 * 子代理会话取发起委派的父轮用户消息 id；x-req-prompt 只在每轮第一个
 * 网关 API 请求携带用户提示词（最多 100 字），记忆整理固定为
 * "MobileWork记忆整理"。
 */

/** x-req-prompt 头的字符上限（接口口径）。 */
export declare const GATEWAY_REQ_PROMPT_MAX_CHARS: 100;

/** 用户输入提示词请求头名。 */
export declare const GATEWAY_REQ_PROMPT_HEADER: "x-req-prompt";

/** 记忆整理会话的 x-req-prompt 固定值。 */
export declare const GATEWAY_MEMORY_CURATION_REQ_PROMPT: "MobileWork记忆整理";

/** 引擎插件写给本机模型代理的内部会话种类头（代理消费后不转发到网关）。 */
export declare const GATEWAY_INTERNAL_KIND_HEADER: "x-mw-context-internal";

/**
 * 引擎插件写给本机模型代理的「子代理所属父轮消息 id」头：取发起委派的
 * task part 所属用户消息（父会话排队新消息时不会串到新轮）；代理不转发。
 */
export declare const GATEWAY_PARENT_MSG_ID_HEADER: "x-mw-parent-msg-id";

/**
 * 引擎插件写给本机模型代理的「本会话当前轮消息 id」头：网关 x-msg-id 在子
 * 代理场景取父轮 id，本机 trace registry / OTEL 关联仍按子会话自己的轮锚
 * 消费（代理不转发到网关）。
 */
export declare const GATEWAY_OWN_MSG_ID_HEADER: "x-mw-own-msg-id";

/**
 * 记忆整理系统提示词的稳定前缀：渲染层构造提示词、引擎插件识别内部会话、
 * 桌面代理兜底识别共用一份。
 */
export declare const MEMORY_CURATION_SYSTEM_PROMPT_PREFIX: string;

/** 按 Unicode 码点截断 x-req-prompt；先 trim，超长取前 maxChars 个字符。 */
export declare function truncateGatewayReqPrompt(text: unknown, maxChars?: number): string;

/** Map `process.platform` → CMCC `osSystem` 枚举（V1.0 字面值 macOS）。 */
export declare function reportOsSystemFromPlatform(platform: NodeJS.Platform): string;

/** 引擎占位标题前缀（title agent 生成前引擎侧的「New session - {ISO}」指纹）。 */
export declare const REPORT_SESSION_PREVIEW_MAX_CHARS: 50;

/**
 * 判定引擎会话标题是否为占位名（「New session - {可解析时间戳}」，容忍 fork
 * 后缀）。与 UI `apps/app/src/app/lib/session-title.ts` 的 isGeneratedSessionTitle
 * 同规则——渲染层/服务端边界隔离不共享 import，改规则需双侧同步。
 */
export declare function isGeneratedReportSessionTitle(
  title: string | null | undefined,
): boolean;

/**
 * 首条用户消息 → 占位标题期的会话名预览：空白归一，超过
 * REPORT_SESSION_PREVIEW_MAX_CHARS 字符截断加 `...`。与 UI 同文件的
 * previewTitleFromUserMessage 同规则，需双侧同步。
 */
export declare function previewReportSessionTitle(text: string | null | undefined): string;

/* ------------------------------------------------------------------ *
 * token 五桶与轮终态（接口 §3.5 / §3.8）
 *
 * 与 reporting.mjs 同段实现成对维护。服务端上报插件（按事件流组装）与渲染层
 * （消息组尾部的消耗/状态行）同源 import：界面显示的消耗量与执行状态，必须与
 * 平台收到的是同一笔账、同一个判决，两侧禁止再写第二份。
 * ------------------------------------------------------------------ */

/**
 * 归一化 token 五桶（引擎消息 `tokens` 的扁平形态，与上报插件内部的
 * MsgAcc.tokens 同形）。
 *
 * 与报文 ModelCallDetail 的对应：input→`inputToken`、output→`outputToken`、
 * reasoning→`reasoningToken`、cacheRead→`cacheReadToken`、
 * cacheWrite→`cacheWriteToken`（wire 字段名带 Token 后缀）；
 * `totalToken` = 五桶之和，由 {@link sumReportTokens} 计算。
 *
 * 刻意全字段必填：这是计费口径的输入，缺桶必须由调用边界显式填 0，不允许
 * 「忘了某个桶 → 静默少算」。
 */
export interface ReportTokenBuckets {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * 五桶求和 = 报文 `totalToken` 口径（含缓存读写的完整计费量），与引擎自身的
 * total 公式逐字一致。
 */
export declare function sumReportTokens(buckets: ReportTokenBuckets | null | undefined): number;

/** {@link deriveReportQaStatus} 的输入：引擎消息终态事实 + 是否用户主动停止。 */
export interface ReportQaStatusInput {
  /** 引擎消息 `info.error.name`；无错误不传。 */
  errorName?: string | null;
  /** 引擎消息 `info.finish`；静默失败/中止为 undefined。 */
  finish?: string | null;
  /** 本轮累计五桶（静默失败判据）。 */
  tokens?: ReportTokenBuckets | null;
  /**
   * 用户主动停止。**唯一判据 = 有效中止标记**（桌面主进程写、插件与渲染层同源读，
   * 见 {@link parseAbortMark}）：两侧必须给同一个值，否则界面状态与上报 qaStatus
   * 会对不上。
   */
  userStopped?: boolean;
}

/**
 * 轮终态判决表（qaStatus）——上报与界面唯一事实源，语义见 reporting.mjs 同名实现。
 * 返回值不含 `intercept`：MAF 拦截是宿主侧事实，由调用方在结果之上覆盖。
 */
export declare function deriveReportQaStatus(input: ReportQaStatusInput): ReportInvokeStatus;

/* ------------------------------------------------------------------ *
 * 用户停止的中止标记：桌面主进程写（abort-marks/<sessionId>.json），
 * 上报插件与渲染层同源读——「点了停止」这个事实只有这一处权威。
 * ------------------------------------------------------------------ */

/** 中止标记有效期（自写入时刻起）；过期按无标记（→ timeout）。 */
export declare const ABORT_MARK_TTL_MS: number;

/** 有效中止标记：`at` = 写入时刻（epoch ms）。 */
export interface ReportAbortMark {
  at: number;
}

/**
 * 校验中止标记载荷：`reason === "stop"`、`at` 为正数、未超过
 * {@link ABORT_MARK_TTL_MS} → `{ at }`；缺失/损坏/过期 → null。
 *
 * `now` 由调用方给（插件组轮时、渲染层读数时各取一次），本函数不读时钟。
 */
export declare function parseAbortMark(payload: unknown, now: number): ReportAbortMark | null;

/* ------------------------------------------------------------------ *
 * 出站应答判定：成功 / 可重试 / 永久无效——上报出站（batchEventList）判定的
 * 唯一事实源，插件直发与清扫共用；语义与分档口径见 reporting.mjs 同名实现。
 * ------------------------------------------------------------------ */

/** 平台成功业务码（HTTP 2xx 且业务码等于它才算入库）。 */
export declare const REPORT_SUCCESS_BUSINESS_CODE: number;

/** 出站判定：`success` 入库；`retryable` 落 outbox 等清扫补投；`permanent` 进 dead-letter。 */
export type ReportSendOutcome = "success" | "retryable" | "permanent";

/** 判定结果；`reason` 只用于日志（`http 503` / `business 401` / `unparsed body`）。 */
export interface ReportSendVerdict {
  outcome: ReportSendOutcome;
  businessCode: number | null;
  reason: string;
}

/** 从应答原文取平台业务码（顶层 `code`，兼容 `data.code`）；非 JSON / 无该字段 → null。 */
export declare function parseReportBusinessCode(body: string | undefined): number | null;

/**
 * 出站判定：HTTP 状态 + 应答原文。HTTP 4xx（408/425/429 除外）判永久无效；
 * 其余非 2xx 判可重试；2xx 里业务码 200 才算成功，401/403/408/425/429 与
 * 5xx 判可重试，其余 4xx 业务码判永久无效，取不到业务码（非 JSON / 空体 /
 * 网关兜底页）判可重试。
 */
export declare function classifyReportResponse(input: {
  status: number;
  body?: string;
}): ReportSendVerdict;
