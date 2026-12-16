/**
 * 冷实例可直接回答的引擎裸读。
 *
 * 固定引擎 1.16.2 的 `GET /mcp`、`GET /permission`、`GET /question` 只反映**目录实例内存**：
 * MCP 连接由实例启动时建立，待处理权限与提问由实例内运行中的会话产生。没有实例就没有这些事实，
 * 为读取它们初始化实例只会先创建一个必然为空的实例，再把冷目录变热。
 *
 * 因此本地工作区在实例未就绪（该目录自本次引擎启动以来从未被触达）时按协议形状返回空结果，
 * 而不是请求引擎。这与 `GET /session/status` 不同：状态表要区分「已确认 idle」和「无从观察」，
 * 空表会被上层当作裁决依据，故那条路由仍返回 503。
 *
 * 口径刻意收窄到这三条无会话参数的裸读；带 requestID 的应答、`/mcp/{name}/*` 连接变更都是显式操作，
 * 允许按需初始化实例。
 */
export type ColdInstanceReadKind = "mcp" | "permission" | "question";

/** 命中则返回该读的种类；其余路由返回 null，按原路径继续代理。 */
export function classifyColdInstanceRead(method: string, path: string): ColdInstanceReadKind | null {
  if (method.toUpperCase() !== "GET") return null;
  const clean = path.split("?")[0].replace(/\/+$/, "");
  if (clean === "/mcp") return "mcp";
  if (clean === "/permission") return "permission";
  if (clean === "/question") return "question";
  return null;
}

/** 该读在没有实例时的空结果：MCP 是 name → status 表，两类待处理请求是数组。 */
export function coldInstanceReadEmptyBody(kind: ColdInstanceReadKind): Record<string, never> | [] {
  return kind === "mcp" ? {} : [];
}

/**
 * 与目录实例无关的引擎读取。
 *
 * 固定引擎 1.16.2 的 `GET /global/health` 反映引擎进程本身，不接受也不使用目录：实测无论不带目录、
 * 带 `?directory=` 还是带 `x-opencode-directory`，都不会创建目录实例。因此它不该被记成目录触达。
 *
 * 沙箱审计历史（`GET /global/sandbox/audit/records`）同类：它按引擎自己冻结的日志根读全部保留记录
 * （跨项目），但**带了 `directory` 就变成精确过滤**，而记录里存的是会话目录（工作区根下的时间戳
 * 子目录），拿工作区根去问必然一条都查不到。所以它同样不接受代理注入的目录（代理侧的判据是
 * `directoryIndependentRead`）：注入只发生在非默认本地工作区，症状就是那类工作区里审计页全空。
 */
export function isDirectoryIndependentEngineRead(method: string, path: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  const clean = path.split("?")[0].replace(/\/+$/, "");
  return clean === "/global/health" || clean === "/global/sandbox/audit/records";
}
