/**
 * VenusGuard 宿主接口的类型契约。
 *
 * 来源:启明星辰交付的《UI旁挂演示代码/venusguard-api.ts》(明确"给 MobileWork 团队
 * 直接复制进自己代码库用")。权威定义在插件侧 `src/dashboard/routes/host/`
 * (envelope.ts / mappers.ts / guard.ts);若两边不一致,以交付文档和插件实现为准,
 * 并回来修这份镜像。apps/server 的 venusguard-proxy.ts 持有错误码表的另一份镜像。
 *
 * 数据通道:渲染层只持 clientToken,打宿主服务端 `/venusguard/*` 代理;插件令牌
 * (hostToken)留在服务端进程(交付文档 §2.7)。
 */

// =============================================================================
// 信封(§3.3)
// =============================================================================

/** 成功响应。`stats` 与 `page` 只在列表接口出现;`stats` 按筛选条件算全集,翻页不变。 */
export type VenusGuardOk<TData, TStats = never> = {
  ok: true
  data: TData
  stats?: TStats
  page?: Page
}

export type VenusGuardFail = {
  ok: false
  error: { code: ErrorCode; message: string }
}

export type VenusGuardResponse<TData, TStats = never> = VenusGuardOk<TData, TStats> | VenusGuardFail

/**
 * 错误码 → HTTP 状态码(§3.6)。前端只按 `code` 分支,不要按状态码。
 * 两个反直觉的:`TENANT_BLOCKED` 是 200(未登录→空列表,不是错误页);
 * `REMOTE_LOCKED` 是 409(策略由服务端集中管控)。
 * `RATE_LIMITED` 是 429(SSE 连接数超限,插件 1.0.3 起)。
 */
export const ERROR_HTTP_STATUS = {
  DB_NOT_READY: 503,
  PLUGIN_OFFLINE: 503,
  TENANT_BLOCKED: 200,
  REMOTE_LOCKED: 409,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INVALID_ARGUMENT: 400,
  INTERNAL: 500,
} as const

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS

/** 游标对前端不透明:原样回传,不要解析或自行构造(§3.4)。 */
export type Cursor = string

export type Page = {
  /** 还有下一页时给出,没有则为 null。 */
  nextCursor: Cursor | null
  hasMore: boolean
  /** 仅消息接口返回:本页末行位置,用于增量拉取(§5.2)。 */
  tailCursor?: Cursor | null
}

// =============================================================================
// 元信息(§4.1)
// =============================================================================

export type MetaDto = {
  apiVersion: number
  pluginVersion: string
  /** 能力清单:guard / sessions / behaviors / stream。看不到就别渲染那个模块。 */
  capabilities: string[]
  db: { ready: boolean; bytes: number }
  /** 当前归属的工号。`isolated` 为真时所有查询都按它过滤。 */
  identity: { staffCode: string; isolated: boolean }
}

// =============================================================================
// 安全开关(§4.2 / §4.3)
// =============================================================================

export type EnforcementMode = "off" | "monitor" | "enforce"

export type GuardModule = "sensitive" | "injection" | "behavior" | "audit"

/** `locked` 为真时把控件置灰并显示 `message`;按"任何非 null 都算锁住"处理。 */
export type GuardLock = {
  locked: boolean
  reason: "REMOTE_MANAGED" | string | null
  message: string | null
}

/**
 * 开关快照。`enabled` 与 `enforcement` 是串联的两道闸:前者只有开和关,后者是插件
 * 自己的三档。界面只出现总开关,`enforcement` 作为只读状态显示——摆成控件会让
 * "关"有两种表示(契约 §4.2 硬约束)。
 */
export type GuardSnapshot = {
  /** 总开关。 */
  enabled: boolean
  /** 插件自身的档位,不受总开关影响。 */
  enforcement: EnforcementMode
  /** 串联结果,当下真正生效的档位:总开关关着时恒为 off。界面显示这个。 */
  effectiveEnforcement: EnforcementMode
  modules: Record<GuardModule, boolean>
  lock: GuardLock
}

/** `PATCH /guard` 请求体,三项都可选;响应是改动后的完整 GuardSnapshot。 */
export type GuardPatch = {
  enabled?: boolean
  enforcement?: EnforcementMode
  modules?: Partial<Record<GuardModule, boolean>>
}

// =============================================================================
// 命中规则与风险等级(§5.2 / §6.1 共用;两会话/行为结构一致,渲染组件可复用)
// =============================================================================

/** `none` 是"安全"而不是"未知":扫过了,没命中。 */
export type RiskLevel = "none" | "low" | "medium" | "high" | "critical"

export type RuleHit = {
  ruleId: string
  ruleType: "sensitive" | "behavior" | "injection"
  /** 已取中文名,可直接显示。 */
  ruleName: string
  severity: RiskLevel | string
  /** 实际生效的动作,不是规则声明的。 */
  action: string
  category: string
  /** 命中的那段文本。 */
  matchedText: string
}

// =============================================================================
// 会话审计(§5)
// =============================================================================

/** 二值化的处置结果。细分状态看各 DTO 的 disposition / status。 */
export type AuditAction = "blocked" | "allowed"

export type SessionDto = {
  sessionId: string
  /** 宿主还没写标题时是「(未命名会话)」占位,不会是空串。 */
  title: string
  lastActiveAt: string | null
  /** 该会话内所有消息的最高风险等级。 */
  riskLevel: RiskLevel
  status: string
  messageCount: number
  blockedCount: number
  flaggedCount: number
}

export type SessionListStats = {
  totalSessions: number
  totalMessages: number
  blockedMessages: number
  flaggedMessages: number
}

export type MessageDto = {
  messageId: string
  sessionId: string
  createdAt: string | null
  /** `system` 角色归入 input:它和用户输入一样是送进模型的东西。 */
  direction: "input" | "output"
  /** 列表接口已截断,见 contentTruncated。 */
  content: string
  contentTruncated: boolean
  action: AuditAction
  /** 细分:blocked / warned / allowed 等。 */
  disposition: string
  riskLevel: RiskLevel
  ruleHits: RuleHit[]
}

export type MessageListStats = {
  totalMessages: number
  blockedMessages: number
  flaggedMessages: number
  /** 整个会话的最高等级,与列表接口同口径(不是当页)。 */
  riskLevel: RiskLevel
}

// =============================================================================
// 行为审计(§6)
// =============================================================================

export type BehaviorKind = "tool_call" | "injection"

/** 注入通道。取值缺失是 unknown,按"未知通道"渲染;枚举日后可能再加。 */
export type InjectionSource =
  | "user_input"
  | "tool_output"
  | "attachment"
  | "llm_output"
  /** 宿主内部会话的一进一出(生成会话标题、压缩上下文时插件也在扫)。 */
  | "memory_prompt"
  | "memory_summary"
  | "unknown"

/** 一条行为事件。两类共用一张表,kind 决定哪些字段有意义。 */
export type BehaviorDto = {
  /** 不透明字符串,勿解析、勿假定格式(两类事件的 id 来自两张表,形态不同)。 */
  eventId: string
  kind: BehaviorKind
  occurredAt: string | null
  sessionId: string | null
  tool: string | null
  /** 工具参数 JSON 串,列表接口已截断。 */
  toolArgs: string | null
  argsTruncated: boolean
  action: AuditAction
  /**
   * 细分状态。工具调用:pending/success/failed/blocked;注入:blocked(整体拒)/
   * dropped(整段丢弃)/redacted(消毒后继续)/allowed——前三者 action 都是 blocked。
   */
  status: string
  riskLevel: RiskLevel
  ruleHits: RuleHit[]
  /** status 为 pending 时为 null。 */
  durationMs: number | null
  /** 仅 kind: injection。 */
  source?: InjectionSource | string
  /**
   * 仅详情接口返回(§6.2)。不是原始全量:插件写入审计库时已截到 2000 字符。
   * 工具通道的注入这里是那次工具调用的返回(藏着注入指令的正文本身)。
   */
  toolOutput?: string | null
}

export type BehaviorListStats = {
  totalEvents: number
  blocked: number
  allowed: number
  byKind: Record<BehaviorKind, number>
}

// =============================================================================
// 查询参数
// =============================================================================

export type PageQuery = {
  /** 默认 20(消息接口 50),上限 100。 */
  limit?: number
  cursor?: Cursor
}

/** 列表接口共用的服务端审计筛选；`all` 属于 UI 状态，不进入插件契约。 */
export type AuditRangeQuery = {
  from?: string
  to?: string
  risk?: RiskLevel
  action?: AuditAction
}

export type SessionListQuery = PageQuery & AuditRangeQuery & {
  status?: "active" | "idle" | "deleted"
  /** 标题模糊匹配。 */
  q?: string
}

export type MessageListQuery = PageQuery & AuditRangeQuery & {
  /** 只看命中过规则的消息。 */
  flaggedOnly?: boolean
}

export type BehaviorListQuery = PageQuery & AuditRangeQuery & {
  kind?: BehaviorKind
  /** 按工具名精确筛选;注入行带工具名时同样会被筛出来。 */
  tool?: string
  sessionId?: string
}
