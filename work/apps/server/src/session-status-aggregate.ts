/**
 * `GET /session/status` 的跨实例聚合 —— 根治「运行中的会话被误判为执行已中断」。
 *
 * opencode 的 status 是**按目录实例隔离的内存态**：每个实例只知道自己那一份
 * busy/retry 表，没有跨实例查询。实例解析口径与 workspace-routing.ts 一致：
 *
 *   `?directory=` → `x-opencode-directory` → `process.cwd()`
 *
 * 而 MobileWork 默认（草稿）工作区里每个会话跑在自己的 session 子目录实例上。
 * 渲染层的对账（reconciler.reconcileSession）用不带 directory 的裸调
 * `client.session.status()` 取全量状态，于是请求落到 cwd 默认实例，返回 `{}`；
 * 渲染层 `data[sessionId] ?? idleStatus` 把「查错了实例」读成「引擎空闲」，
 * 正在流式输出的会话被判 interrupted，挂出假的「执行已中断」横幅。
 *
 * 根因是 status map 不完备，不是渲染层的兜底写错了：多实例路由知识属于服务端层
 * （见 proxyLocalWorkspaceEventStream 对 `/event` 的同类处理、sendSessionlessReply
 * 对 reply 的扇出）。所以在代理层把裸调 status 扇出到本工作区的全部 live 实例并
 * 合并，map 一旦完备，`?? idleStatus` 的语义自然正确，渲染层无需改动。
 *
 * 失败一律不静默（见 aggregateSessionStatus）：任一实例查不到就整体失败，绝不
 * 回一个「少了几个会话」的部分表 —— 那等于把本次修的 bug 换个入口复发。
 */
import { ApiError } from "./errors.js";

/**
 * status 扇出的目标实例集合与 sessionless reply 扇出共用同一份目录解析逻辑
 * （委托而非复制）。调用方（server.ts）按协调器是否在场传不同口径：
 * 协调器在场时只查「这台引擎上确实有实例」的目录（就绪 ∪ 引擎联系过，root 排最后），
 * 缺省时回退旧口径（touched + root 首选）。语义见 sessionless-reply-routing.ts：
 * root 必查（非默认工作区的唯一实例、以及子目录隔离之前的遗留会话都在那里），
 * 冷目录不查（没有 live 实例，探它只会触发一次 60-120s 的冷启动却什么也学不到）。
 */
export { resolveSessionlessReplyDirectories as resolveSessionStatusDirectories } from "./sessionless-reply-routing.js";

/** 一个实例返回的 sessionID → status 表；status 原样透传，本模块只读 `type`。 */
export type SessionStatusMap = Record<string, Record<string, unknown>>;

/**
 * 是否是需要聚合的裸 status 读。
 *
 * 刻意收窄到 `GET /session/status` 一条路由（与 isSessionlessReplyRequest 同样的
 * 窄口径纪律）：其余路由要么自带 session id 已被 classifyOpencodeSessionRequest
 * 正确路由，要么本就是单实例语义，扇出只是白费上游请求。
 */
export function isOpencodeSessionStatusRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  const clean = path.split("?")[0].replace(/\/+$/, "");
  return clean === "/session/status";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdleStatus(status: Record<string, unknown>): boolean {
  return status.type === "idle";
}

/**
 * 解析一个实例的 status 响应体。形状不符（非 JSON、非对象、条目非对象）返回
 * null,由调用方转成显式失败 —— 静默当成空表就是本 bug 的复发路径。
 */
export function parseSessionStatusMap(body: string): SessionStatusMap | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const out: SessionStatusMap = {};
  for (const [sessionId, status] of Object.entries(parsed)) {
    if (!isPlainObject(status)) return null;
    out[sessionId] = status;
  }
  return out;
}

/**
 * 合并多实例 status 表。
 *
 * 一个会话只属于一个实例,键跨实例天然互斥,正常情况就是并集。碰撞只可能来自
 * 上游语义变化(例如某实例开始回报邻居目录的会话),此时保留非 idle 的那条:
 * 本模块存在的理由就是「不得把活跃说成空闲」,碰撞时的取舍必须同向。
 */
export function mergeSessionStatusMaps(parts: readonly SessionStatusMap[]): SessionStatusMap {
  const out: SessionStatusMap = {};
  for (const part of parts) {
    for (const [sessionId, status] of Object.entries(part)) {
      const existing = out[sessionId];
      if (existing && isIdleStatus(status) && !isIdleStatus(existing)) continue;
      out[sessionId] = status;
    }
  }
  return out;
}

/**
 * 向每个候选目录并发查询 status 并合并成一个 `/session/status` 形状的响应。
 *
 * 并发而非串行:渲染层对账是 `Promise.all([messages, message, status])`,串行扇出
 * 会把对账延迟乘以实例数。每个 send 由调用方自带超时/断连守卫(server.ts 的
 * guardUpstream),因此 Promise.all 早退时挂着的请求不会永久悬挂。
 *
 * 任一目录失败即整体抛错(502/504),不返回部分结果:渲染层 reconcileSession 会
 * catch 成 null → withheld(与「引擎不可达」同一口径,不裁决、不挂横幅),这是安全侧;
 * 而一个缺了正在运行那条会话的「成功」响应会被当成权威事实,直接复发假中断。
 */
export async function aggregateSessionStatus(input: {
  directories: readonly string[];
  send: (directory: string) => Promise<Response>;
  /** 现场可观测性（Phase 0）：逐目录慢/失败与总耗时（缺省静默，测试不受影响）。 */
  log?: (line: string) => void;
}): Promise<Response> {
  const slowMs = 1000;
  const startedAt = Date.now();
  const parts = await Promise.all(
    input.directories.map(async (directory) => {
      const directoryStartedAt = Date.now();
      try {
        const result = await querySessionStatus(directory, input.send);
        const ms = Date.now() - directoryStartedAt;
        if (ms >= slowMs) {
          input.log?.(`[status-fanout] ${JSON.stringify({ directory, ms, ok: true })}`);
        }
        return result;
      } catch (error) {
        input.log?.(`[status-fanout] ${JSON.stringify({
          directory,
          ms: Date.now() - directoryStartedAt,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })}`);
        throw error;
      }
    }),
  );
  const totalMs = Date.now() - startedAt;
  if (totalMs >= slowMs) {
    input.log?.(`[status-fanout] ${JSON.stringify({
      totalMs,
      dirs: input.directories.length,
      ok: true,
    })}`);
  }
  return new Response(JSON.stringify(mergeSessionStatusMaps(parts)), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function querySessionStatus(
  directory: string,
  send: (directory: string) => Promise<Response>,
): Promise<SessionStatusMap> {
  let response: Response;
  try {
    response = await send(directory);
  } catch (error) {
    // 守卫已经给出的语义（超时 504 等）原样保留；传输层裸错按上游请求失败上报,
    // 与 unwrapOpencodeResult 的 opencode_request_failed 口径一致,好让
    // isTransientOpencodeInstanceError 之类的分类继续成立。
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "opencode_request_failed", "OpenCode session status request failed", {
      body: error,
      directory,
      path: "/session/status",
    });
  }
  const body = await response.text();
  if (!response.ok) {
    throw new ApiError(502, "opencode_request_failed", "OpenCode session status request failed", {
      status: response.status,
      body,
      directory,
      path: "/session/status",
    });
  }
  const parsed = parseSessionStatusMap(body);
  if (!parsed) {
    throw new ApiError(502, "opencode_request_failed", "OpenCode returned an unreadable session status payload", {
      status: response.status,
      directory,
      path: "/session/status",
    });
  }
  return parsed;
}
