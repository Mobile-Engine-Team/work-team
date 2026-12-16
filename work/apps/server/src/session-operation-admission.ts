/**
 * 会话操作准入（H2-03…H2-06 单用户等价·第一半）。
 *
 * 纯逻辑：只回答「这条**归一化后**的代理请求属于四类会话操作中的哪一类」，不做任何 I/O、
 * 不镜像请求体 schema、不认识登录主体/登录代次（本分支没有这两个概念）。
 * 服务端（server.ts 的 proxyOpencodeRequest）在**任何 markOpencodeDirectoryTouched 之前**
 * 用它拦下「用 `?workspace=` 指定工作区」的会话请求：让畸形/旁路请求直接 400，
 * 而不是先把目标目录焐热、再在转发/引擎侧失败。
 *
 * 判定口径见 docs/designs/cold-hot-session-port.md §3.18。
 */

export type SessionOperationKind = "none" | "creation" | "execution" | "maintenance";

/** execution：`POST /session/:id/<action>`（6 类）。 */
const EXECUTION_ACTIONS: readonly string[] = [
  "message",
  "prompt_async",
  "command",
  "shell",
  "init",
  "summarize",
];

/** maintenance：`POST /session/:id/<action>`（4 类）。 */
const MAINTENANCE_POST_ACTIONS: readonly string[] = ["fork", "revert", "unrevert", "share"];

/**
 * 分类一条会话操作请求。
 *
 * - `creation`：`POST /session`
 * - `execution`：`POST /session/:id/{message,prompt_async,command,shell,init,summarize}`
 * - `maintenance`：`PATCH /session/:id`、`DELETE /session/:id`、
 *   `POST /session/:id/{fork,revert,unrevert,share}`、`DELETE /session/:id/share`、
 *   `DELETE /session/:id/message/:msg[/part/:prt]`（共 9 类），**且** `hasMaintenanceIntent` 为真；
 *   缺意图则退化为 `none`。
 * - `none`：其余一切（例如 `GET /session/:id`、`POST /session/:id/abort`、`/provider`）。
 */
export function classifySessionOperation(input: {
  method: string;
  path: string;
  hasMaintenanceIntent: boolean;
}): SessionOperationKind {
  // 归一化口径与 session-aggregate.ts 的分类一致：忽略查询串与尾斜杠。调用方传的已是
  // normalizeOpencodeProxyPath 去掉 `/opencode` 挂载前缀后的路径。
  const clean = (input.path.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
  const method = input.method.toUpperCase();

  // creation：`POST /session`（代理要在 create 分支分配时间目录）。
  if (clean === "/session") return method === "POST" ? "creation" : "none";

  // 只有 `/session/:id` 及其子路径参与判定；其余（含 `/provider`）一律 none。
  const match = clean.match(/^\/session\/[^/]+((?:\/[^/]+)*)$/);
  if (!match) return "none";
  const tail = (match[1] ?? "").split("/").filter((segment) => segment !== "");
  const head = tail[0] ?? "";

  // execution：`POST /session/:id/{message,prompt_async,command,shell,init,summarize}`。
  if (method === "POST" && tail.length === 1 && EXECUTION_ACTIONS.includes(head)) {
    return "execution";
  }

  if (input.hasMaintenanceIntent && isMaintenanceShape(method, tail)) return "maintenance";
  return "none";
}

function isMaintenanceShape(method: string, tail: readonly string[]): boolean {
  const head = tail[0] ?? "";
  if (method === "PATCH" || method === "DELETE") {
    // `PATCH /session/:id`、`DELETE /session/:id`
    if (tail.length === 0) return true;
    // `DELETE /session/:id/share`
    if (method === "DELETE" && tail.length === 1 && head === "share") return true;
    // `DELETE /session/:id/message/:msg`、`DELETE /session/:id/message/:msg/part/:prt`
    if (method === "DELETE" && head === "message") {
      return tail.length === 2 || (tail.length === 4 && tail[2] === "part");
    }
    return false;
  }
  // `POST /session/:id/{fork,revert,unrevert,share}`
  return method === "POST" && tail.length === 1 && MAINTENANCE_POST_ACTIONS.includes(head);
}
