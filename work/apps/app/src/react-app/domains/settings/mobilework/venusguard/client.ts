/**
 * VenusGuard 安全面板的数据客户端:渲染层 → 宿主 server `/venusguard/*` 代理 →
 * 插件 dashboard。只持 clientToken(hostToken 留在 server 进程,交付文档 §2.7)。
 *
 * 连接坐标复用 resolveOpenworkConnection(桌面运行时优先,回落 stored settings),
 * 面板是低频 UI,连接解析做 30s 缓存即可。
 */
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection"
import { t } from "@/i18n"
import { venusguardRequest, buildVenusguardQuery } from "@/react-app/domains/shared/venusguard/http"
export { buildVenusguardQuery } from "@/react-app/domains/shared/venusguard/http"
import type {
  BehaviorDto,
  BehaviorListQuery,
  BehaviorListStats,
  ErrorCode,
  GuardPatch,
  GuardSnapshot,
  MetaDto,
  MessageDto,
  MessageListQuery,
  MessageListStats,
  SessionDto,
  SessionListQuery,
  SessionListStats,
  VenusGuardOk,
} from "./api-types"

/** 插件信封失败被展开成本地异常:面板只按 code 分支。 */
export class VenusGuardError extends Error {
  readonly code: ErrorCode | string

  constructor(code: ErrorCode | string, message: string) {
    super(message)
    this.code = code
  }
}

const CONNECTION_TTL_MS = 30_000

let connectionCache: { baseUrl: string; token: string; readAt: number } | null = null

/** server 端口随引擎/工作区重启会变,刻意带 TTL 短缓存而非永久持有。 */
async function resolveConnection(): Promise<{ baseUrl: string; token: string }> {
  if (connectionCache && Date.now() - connectionCache.readAt < CONNECTION_TTL_MS) {
    return connectionCache
  }
  const connection = await resolveOpenworkConnection()
  const baseUrl = connection.normalizedBaseUrl?.replace(/\/+$/, "") ?? ""
  const token = connection.resolvedToken ?? ""
  if (!baseUrl || !token) {
    throw new VenusGuardError("SERVER_DOWN", t("mw_settings.vg.error.disconnected"))
  }
  connectionCache = { baseUrl, token, readAt: Date.now() }
  return connectionCache
}

export function invalidateVenusguardConnectionCache(): void {
  connectionCache = null
}

type ApiOptions = {
  method?: "GET" | "PATCH"
  body?: GuardPatch
  query?: Record<string, string | number | boolean | undefined>
}

async function venusguardApi<TData, TStats = never>(
  path: string,
  options: ApiOptions = {},
): Promise<VenusGuardOk<TData, TStats>> {
  const { baseUrl, token } = await resolveConnection()
  const response = await venusguardRequest({ normalizedBaseUrl: baseUrl, resolvedToken: token },
    `${path}${buildVenusguardQuery(options.query ?? {})}`, {
      method: options.method, body: options.body, signal: AbortSignal.timeout(10_000),
    })

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new VenusGuardError("SERVER_DOWN", t("mw_settings.vg.error.invalid_response", { status: response.status }))
  }
  const parsed = payload as { ok?: boolean; error?: { code?: string; message?: string }; data?: TData; stats?: TStats; page?: VenusGuardOk<TData, TStats>["page"] }
  if (parsed?.ok === true && "data" in parsed) {
    return {
      ok: true,
      data: parsed.data as TData,
      stats: parsed.stats,
      page: parsed.page,
    }
  }
  const code = parsed?.error?.code ?? "INTERNAL"
  const message = parsed?.error?.message ?? t("mw_settings.vg.error.request_failed", { status: response.status })
  throw new VenusGuardError(code, message)
}

export async function fetchVenusguardMeta(): Promise<MetaDto> {
  const result = await venusguardApi<MetaDto>("/api/v1/host/meta")
  return result.data
}

export async function fetchVenusguardGuard(): Promise<GuardSnapshot> {
  const result = await venusguardApi<GuardSnapshot>("/api/v1/host/guard")
  return result.data
}

/** PATCH 响应即改动后的完整快照,不必再 GET 一次。 */
export async function patchVenusguardGuard(patch: GuardPatch): Promise<GuardSnapshot> {
  const result = await venusguardApi<GuardSnapshot, never>("/api/v1/host/guard", {
    method: "PATCH",
    body: patch,
  })
  return result.data
}

export async function fetchVenusguardBehaviors(query: BehaviorListQuery = {}): Promise<
  VenusGuardOk<BehaviorDto[], BehaviorListStats>
> {
  return venusguardApi<BehaviorDto[], BehaviorListStats>("/api/v1/host/behaviors", {
    query: { ...query },
  })
}

export async function fetchVenusguardBehaviorDetail(eventId: string): Promise<BehaviorDto> {
  const result = await venusguardApi<BehaviorDto>(
    `/api/v1/host/behaviors/${encodeURIComponent(eventId)}`,
  )
  return result.data
}

export async function fetchVenusguardSessions(query: SessionListQuery = {}): Promise<
  VenusGuardOk<SessionDto[], SessionListStats>
> {
  return venusguardApi<SessionDto[], SessionListStats>("/api/v1/host/sessions", {
    query: { ...query },
  })
}

export async function fetchVenusguardMessages(
  sessionId: string,
  query: MessageListQuery = {},
): Promise<VenusGuardOk<MessageDto[], MessageListStats>> {
  return venusguardApi<MessageDto[], MessageListStats>(
    `/api/v1/host/sessions/${encodeURIComponent(sessionId)}/messages`,
    {
      query: { ...query },
    },
  )
}
