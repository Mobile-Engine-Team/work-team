/**
 * `GET /permission` 与 `GET /question` 的跨实例聚合 —— 根治「待应答 HITL 快照
 * 只有 root 实例一份」。
 *
 * 与 `/session/status` 同源的问题（见 session-status-aggregate.ts）：opencode 的
 * 待应答表是**按目录实例隔离的内存态**，每个实例只知道自己那一份，没有跨实例查询。
 * 实例解析口径与 workspace-routing.ts 一致：
 *
 *   `?directory=` → `x-opencode-directory` → `process.cwd()`
 *
 * 而 MobileWork 默认（草稿）工作区里每个会话跑在自己的 session 子目录实例上。
 * 远程控制桥（engine-bridge.mjs 的 `listPendingHitl`）按协议发裸调
 * `GET /permission` + `GET /question`（无 directory），于是快照只含 root 实例的
 * pending。对账语义（remote-control-client.mjs 的 reconcilePendingHitl）是「快照
 * 没有、且是快照前登记的就删除」——root-only 快照会把子目录实例里**仍然挂起**的
 * 提问/授权当作已终结删除，卡片消失、应答 -32006，工具调用永久搁浅。
 *
 * 修法与 status 聚合一致：多实例路由知识属于服务端层，在代理层把裸调列表扇出到
 * 本工作区的全部 live 实例并合并，调用方（桌面桥 / 渲染层 reload 门禁）无需改动。
 * 显式带 directory 的定向读不走聚合（渲染层 hitl-snapshot 按会话目录拉取）。
 *
 * 失败一律不静默（见 aggregatePendingHitlList）：任一实例查不到就整体失败，绝不
 * 回一个「少了几个请求」的部分列表 —— 那会被对账当成「已终结」而误删卡片，正是
 * 本模块要修的故障。
 */
import { ApiError } from "./errors.js";

/** 一个实例返回的待应答列表；条目形状原样透传，本模块只认 `id` 做去重。 */
export type PendingHitlList = Array<Record<string, unknown>>;

/** 无 session 的待应答列表路由：引擎的 pending 快照只有这两条。 */
const PENDING_HITL_LIST_ROUTES = new Set(["/permission", "/question"]);

/**
 * 是否是需要聚合的裸列表读。
 *
 * 刻意收窄到 `GET /permission` 与 `GET /question` 两条列表路由（与
 * isSessionlessReplyRequest / isOpencodeSessionStatusRequest 同样的窄口径纪律）：
 * 其余路由要么自带 session id 已被 classifyOpencodeSessionRequest 正确路由，要么
 * 本就是单实例语义，扇出只是白费上游请求。
 */
export function isOpencodePendingHitlListRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  const clean = path.split("?")[0].replace(/\/+$/, "");
  return PENDING_HITL_LIST_ROUTES.has(clean);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 解析一个实例的列表响应体。形状不符（非 JSON、非数组、条目非对象）返回 null，
 * 由调用方转成显式失败 —— 静默当成空表就是对账误删卡片的复发路径。
 */
export function parsePendingHitlList(body: string): PendingHitlList | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  for (const entry of parsed) {
    if (!isPlainObject(entry)) return null;
  }
  return parsed as PendingHitlList;
}

/**
 * 合并多实例列表：一个请求只属于一个实例，正常情况就是拼接。按 `id` 防御性去重
 * （首见优先）——重复条目会让手机端同一张卡收两次 asked，虽然端侧按 requestID
 * 幂等，但没有理由把重复下发出去。无 `id` 的条目原样保留（形状由调用方校验）。
 */
export function mergePendingHitlLists(parts: readonly PendingHitlList[]): PendingHitlList {
  const out: PendingHitlList = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const entry of part) {
      const id = typeof entry.id === "string" ? entry.id : null;
      if (id !== null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      out.push(entry);
    }
  }
  return out;
}

/**
 * 向每个候选目录并发查询待应答列表并合并成一个引擎形状的响应。
 *
 * 并发而非串行：与 status 聚合同理由（调用方对账延迟随实例数放大）。每个 send
 * 由调用方自带超时/断连守卫（server.ts 的 guardUpstream）。
 *
 * 任一目录失败即整体抛错（502/504），不返回部分结果：部分列表会被对账读成
 * 「缺失即已终结」，误删仍挂起的卡片。
 */
export async function aggregatePendingHitlList(input: {
  path: string;
  directories: readonly string[];
  send: (directory: string) => Promise<Response>;
}): Promise<Response> {
  const parts = await Promise.all(
    input.directories.map((directory) => queryPendingHitlList(input.path, directory, input.send)),
  );
  return new Response(JSON.stringify(mergePendingHitlLists(parts)), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function queryPendingHitlList(
  path: string,
  directory: string,
  send: (directory: string) => Promise<Response>,
): Promise<PendingHitlList> {
  let response: Response;
  try {
    response = await send(directory);
  } catch (error) {
    // 守卫已经给出的语义（超时 504 等）原样保留；传输层裸错按上游请求失败上报。
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "opencode_request_failed", "OpenCode pending HITL request failed", {
      body: error,
      directory,
      path,
    });
  }
  const body = await response.text();
  if (!response.ok) {
    throw new ApiError(502, "opencode_request_failed", "OpenCode pending HITL request failed", {
      status: response.status,
      body,
      directory,
      path,
    });
  }
  const parsed = parsePendingHitlList(body);
  if (!parsed) {
    throw new ApiError(502, "opencode_request_failed", "OpenCode returned an unreadable pending HITL payload", {
      status: response.status,
      directory,
      path,
    });
  }
  return parsed;
}
