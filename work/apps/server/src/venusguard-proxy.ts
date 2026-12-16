/**
 * VenusGuard 安全面板代理层:把渲染层的 `/venusguard/*` 请求转发到插件的本地
 * dashboard(`http://127.0.0.1:<port>/api/v1/host/*`)。
 *
 * 职责边界(插件交付契约 §2.7):**用户级鉴权由宿主在 server.ts 前缀拦截里完成**
 * (requireClient);本模块负责握手文件校验、写操作门禁与转发。插件的 hostToken
 **只留在本进程**,不下发给渲染进程。
 *
 * 参考实现:启明星辰交付的《UI旁挂演示代码/venusguard-proxy.ts》(明确"给 MobileWork
 * 团队照抄用"),按本仓库惯例融合;错误信封与错误码表是插件契约的镜像
 *(插件侧权威定义:`src/dashboard/routes/host/envelope.ts`),两边必须同步改。
 */
import fs from "node:fs"
import path from "node:path"
import { mobileworkEngineHostRoot } from "@openwork/mobilework-paths"

/** 挂载前缀。剥掉它之后的部分原样转发给插件。 */
export const VENUSGUARD_PREFIX = "/venusguard"

/** 只允许打到插件的宿主接口;控制台那套 `/api/*` 不在代理范围内。 */
const ALLOWED_TARGET_PREFIX = "/api/v1/host"

/** 与插件 `src/server/host-runtime.ts` 的 HANDSHAKE_SCHEMA 对齐。 */
const HANDSHAKE_SCHEMA = 1

/** 心跳过期阈值:插件每 30 秒写一次,按 3 倍宽容(插件被强杀来不及删文件的兜底)。 */
const HEARTBEAT_STALE_MS = 90_000

/** 普通请求超时;`/stream` 是 SSE,不设超时。 */
const REQUEST_TIMEOUT_MS = 5_000

/** 握手文件按 mtime+size 缓存,避免每个请求都读盘。 */
const HANDSHAKE_CACHE_MS = 2_000

// =============================================================================
// 错误信封(插件契约 §3.3/§3.6 的镜像;渲染层 api-types.ts 持有同一份)
// =============================================================================

// 自用枚举:仅供本层 envelopeError 构造错误信封,不解析插件发来的 code(插件响应
// 原样透传)。插件 1.0.3 起新增 RATE_LIMITED(429,SSE 连接数超限),此处无需补。
const ERROR_HTTP_STATUS = {
  DB_NOT_READY: 503,
  PLUGIN_OFFLINE: 503,
  TENANT_BLOCKED: 200,
  REMOTE_LOCKED: 409,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INVALID_ARGUMENT: 400,
  INTERNAL: 500,
} as const

type ErrorCode = keyof typeof ERROR_HTTP_STATUS

/**
 * 错误一律用插件那套信封(`{ ok:false, error:{ code, message } }`):面板只写一套
 * 错误分支,代理层的失败和插件的失败长得一样,不必区分"这个 503 是谁给的"。
 */
function envelopeError(code: ErrorCode, message: string): Response {
  return new Response(JSON.stringify({ ok: false, error: { code, message } }), {
    status: ERROR_HTTP_STATUS[code],
    headers: { "Content-Type": "application/json; charset=utf-8" },
  })
}

// =============================================================================
// 握手文件(插件启动时写、退出时删,代理层据此找到插件)
// =============================================================================

type HandshakeFile = {
  schema: number
  /** 形如 `http://127.0.0.1:<port>`,只接受 http + 回环。 */
  baseUrl: string
  /** 插件令牌,只留在本进程。 */
  token: string
  pid: number
  /** ISO 时间串,插件每 30 秒写一次。 */
  heartbeatAt: string
  apiVersion?: number
  pluginVersion?: string
}

type HandshakeState = { ok: true; handshake: HandshakeFile } | { ok: false; reason: string }

function handshakeFilePath(): string {
  const override = String(process.env.VENUSGUARD_RUNTIME_FILE ?? "").trim()
  if (override) return path.resolve(override)
  // 与插件写文件用的同一套渠道根契约（优先读宿主编译注入的 MOBILEWORK_HOST_ROOT，
  // 见 docs/designs/venusguard-host-root-contract.md）。不要换成 mobileworkRoot()——
  // dev 下 HOME 被重定向，会读到另一个目录。
  return path.join(mobileworkEngineHostRoot(), "venusguard-runtime.json")
}

/** 只接受回环:握手文件是本地文件,被改成外部地址后本代理就成了带宿主身份的 SSRF 跳板。 */
function isLoopbackBaseUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:") return false
    const host = url.hostname.replace(/^\[|\]$/g, "")
    return host === "127.0.0.1" || host === "::1"
  } catch {
    return false
  }
}

/** 进程是否还在。ESRCH 是真没了;EPERM 说明 pid 已属别的用户,同样不是我们的插件。 */
function isPidAlive(pid: unknown): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false
  try {
    process.kill(pid as number, 0)
    return true
  } catch {
    return false
  }
}

let handshakeCache: { stamp: string; readAt: number; result: HandshakeState } | null = null

function readHandshake(): HandshakeState {
  const file = handshakeFilePath()

  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    handshakeCache = null
    return { ok: false, reason: "插件未运行(未找到握手文件)" }
  }

  const stamp = `${stat.mtimeMs}:${stat.size}`
  if (handshakeCache && handshakeCache.stamp === stamp && Date.now() - handshakeCache.readAt < HANDSHAKE_CACHE_MS) {
    return handshakeCache.result
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf-8"))
  } catch {
    // 插件先写临时文件再改名,理论读不到半个 JSON;真读到了就不进缓存,下次重读。
    return { ok: false, reason: "握手文件无法解析" }
  }

  const result = validateHandshake(parsed)
  handshakeCache = { stamp, readAt: Date.now(), result }
  return result
}

function validateHandshake(data: unknown): HandshakeState {
  if (!data || typeof data !== "object") return { ok: false, reason: "握手文件内容非法" }
  const candidate = data as Partial<HandshakeFile>

  if (candidate.schema !== HANDSHAKE_SCHEMA) {
    return { ok: false, reason: `握手文件版本不被支持(schema=${String(candidate.schema)})` }
  }
  if (typeof candidate.baseUrl !== "string" || !isLoopbackBaseUrl(candidate.baseUrl)) {
    return { ok: false, reason: "握手文件里的地址不是回环地址,已拒绝转发" }
  }
  if (typeof candidate.token !== "string" || !candidate.token) {
    return { ok: false, reason: "握手文件缺少令牌" }
  }
  if (!isPidAlive(candidate.pid)) {
    return { ok: false, reason: "插件进程已退出" }
  }
  const beat = Date.parse(String(candidate.heartbeatAt ?? ""))
  if (!Number.isFinite(beat) || Date.now() - beat > HEARTBEAT_STALE_MS) {
    return { ok: false, reason: "插件心跳已过期" }
  }
  return { ok: true, handshake: candidate as HandshakeFile }
}

// =============================================================================
// 操作者身份(与插件读同一组文件,两边交叉核对看到的工号必然一致)
// =============================================================================

type Actor = { staffCode: string }

function currentActor(): Actor {
  const root = mobileworkEngineHostRoot()
  for (const name of ["current-account.json", "session.json"]) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, name), "utf-8")) as {
        account?: Record<string, unknown>
      }
      const account = parsed?.account
      if (!account || typeof account !== "object") continue
      const code = [account.reportUserName, account.displayName, account.username]
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .find(Boolean)
      if (!code) continue
      return { staffCode: code }
    } catch {
      // 文件缺失或损坏就试下一个;都没有则视为未登录。
    }
  }
  return { staffCode: "" }
}

// =============================================================================
// 转发
// =============================================================================

/** `/stream` 是 SSE:不能设超时,也不能等 body 收完。 */
function isStreamRequest(targetPath: string): boolean {
  return targetPath === `${ALLOWED_TARGET_PREFIX}/stream` || targetPath.endsWith("/stream")
}

/**
 * 是否绑在回环上。远程访问模式下禁止修改安全策略——"远程关掉别人机器的安全防护"
 * 这个后果,clientToken 承担不起(契约 §2.8)。
 */
function isLoopbackBind(host: string | undefined): boolean {
  const value = String(host ?? "").trim()
  return value === "127.0.0.1" || value === "::1" || value === "localhost"
}

/**
 * 处理一个 `/venusguard/*` 请求。调用方(server.ts 前缀拦截)已完成 requireClient
 * 鉴权;本机登录用户即可修改开关(桌面单用户场景,clientToken 即本人),角色门禁
 * 不引入,插件侧 REMOTE_MANAGED 锁定仍兜底。
 */
export async function proxyVenusguardRequest(input: {
  request: Request
  url: URL
  serverHost: string | undefined
}): Promise<Response> {
  const { request, url, serverHost } = input

  const targetPath = url.pathname.slice(VENUSGUARD_PREFIX.length) || "/"

  // 自检端点,不转发:插件显示离线时能直接说出是文件没找到、心跳过期还是地址非回环。
  if (targetPath === "/probe") {
    return new Response(JSON.stringify({ ok: true, data: venusguardProbe() }, null, 2), {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    })
  }

  if (!targetPath.startsWith(`${ALLOWED_TARGET_PREFIX}/`) && targetPath !== ALLOWED_TARGET_PREFIX) {
    return envelopeError("NOT_FOUND", "接口不存在")
  }
  // 前缀对了也仍要挡穿越:`/api/v1/host/../../sensitive-rules` 的编码形态(%2e%2e)
  // 不会被 URL 规范化掉,而 pathname 是解码后的值。
  if (targetPath.includes("..")) {
    return envelopeError("INVALID_ARGUMENT", "路径非法")
  }

  if (request.method !== "GET" && request.method !== "HEAD" && !isLoopbackBind(serverHost)) {
    return envelopeError("FORBIDDEN", "远程访问模式下不允许修改安全策略")
  }

  const state = readHandshake()
  if (!state.ok) {
    return envelopeError("PLUGIN_OFFLINE", state.reason)
  }

  const target = new URL(state.handshake.baseUrl)
  target.pathname = targetPath
  target.search = url.search

  const headers = new Headers()
  headers.set("Authorization", `Bearer ${state.handshake.token}`)
  headers.set("Accept", request.headers.get("accept") ?? "application/json")
  // 操作者身份:插件写进审计并上报,同时用本地身份文件交叉核对(契约 §2.6)。
  // header 值只允许 ByteString,中文工号(如"程小磊")必须先 percent-encode,
  // 否则 Headers.set 直接抛 TypeError(实测踩坑;对方演示代码同款问题)。
  const actor = currentActor()
  const actorHeader = actor.staffCode ? encodeURIComponent(actor.staffCode) : "unknown"
  headers.set("X-VenusGuard-Actor", actorHeader)

  const streaming = isStreamRequest(targetPath)
  let body: string | undefined
  if (request.method !== "GET" && request.method !== "HEAD") {
    // 写请求的 body 只有一个小 JSON,读成字符串转发比流省事,也免了 duplex 的讲究。
    body = await request.text()
    headers.set("Content-Type", request.headers.get("content-type") ?? "application/json")
  }

  let upstream: Response
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      // SSE 要长连,不能给它超时;普通请求 5 秒够了,插件是本机进程内查询。
      signal: streaming ? request.signal : AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ""
    const timedOut = name === "TimeoutError" || name === "AbortError"
    // 转发失败一律 PLUGIN_OFFLINE:面板眼里"插件没起来"和"插件不响应"是同一件事,
    // 处理方式(空态 + 重试)也相同。
    handshakeCache = null
    return envelopeError("PLUGIN_OFFLINE", timedOut ? "插件响应超时" : "无法连接插件")
  }

  // 只带过必要的响应头:upstream 的 content-length/content-encoding 在 fetch 解码后
  // 可能已不成立,照抄会让运行时按错的长度截断 body。
  const outHeaders = new Headers()
  const contentType = upstream.headers.get("content-type")
  if (contentType) outHeaders.set("Content-Type", contentType)
  if (streaming) {
    outHeaders.set("Cache-Control", "no-cache, no-transform")
    outHeaders.set("Connection", "keep-alive")
    outHeaders.set("X-Accel-Buffering", "no")
  }

  return new Response(upstream.body, { status: upstream.status, headers: outHeaders })
}

export type VenusguardProbeResult = {
  handshakeFile: string
  online: boolean
  reason: string | null
  baseUrl: string | null
  actor: string | null
}

/** 代理层视角的插件状态,供 `/venusguard/probe` 排障用。 */
export function venusguardProbe(): VenusguardProbeResult {
  const state = readHandshake()
  return {
    handshakeFile: handshakeFilePath(),
    online: state.ok,
    reason: state.ok ? null : state.reason,
    baseUrl: state.ok ? state.handshake.baseUrl : null,
    actor: currentActor().staffCode || null,
  }
}
