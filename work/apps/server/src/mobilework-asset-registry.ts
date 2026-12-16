import { serverEnvironment, withServerFiles } from "./server-file-scope.js";
/**
 * MobileWork 资产注册表：`~/.mobilework/experts/` 下的两个只由本模块写入的
 * JSON 文件（expert-meta.json / tool-meta.json）。
 *
 * - 写入方：server.ts 的专家/连接器注册路由（唤起资产专家、连接连接器时登记
 *   agentId / mcpServerName → 资产 assetId/assetName）。
 * - 读取方：上报插件 mobilework-reporting-core.ts（只读同两份文件，把上报的
 *   expertList/expertGroupList/mcp 节点还原成资产身份）。
 *
 * 两份注册表共用同一套纪律：进程内 Map 缓存 + 就地变更（不替换实例）+ 自愈
 * 写链（前序写失败不阻塞后序）+ tmp 兄弟文件 rename 原子落盘 + 加载永不
 * reject（失败降级为空 Map 且缓存该结果）。
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { mobileworkExpertMetaPath, mobileworkToolMetaPath } from "@openwork/mobilework-paths";

/* ------------------------------------------------------------------ *
 * Expert meta persistence — agentId → assetId/assetName mapping
 * ------------------------------------------------------------------ */

/**
 * Asset identity of a summoned expert. The client registers one row when it
 * summons an asset expert (via the server.ts expert-meta route), mapping the
 * engine agent id to the asset interface's assetId/assetName so the reported
 * expertList carries asset identity instead of the raw agent id (msg.mode).
 * `kind` marks a 专家团 (team) registration so the reporting plugin reports it
 * under expertGroupList instead of flattening it into expertList; older
 * persisted rows without `kind` are treated as individual experts.
 */
export type ExpertMeta = {
  assetId: string;
  assetName: string;
  updatedAt: number;
  kind?: "expert" | "group";
  /** 专家团（kind="group"）的静态成员 agent id 清单。V1.0 报文不携带成员清单（ExpertGroupInfo 瘦身四字段），登记保留供注册链与后续扩展使用。 */
  memberIds?: string[];
  /** 专家/数智员工类型（接口 §3.6 agentType）：1=MobileWork 专家（默认），2=数智员工。缺省按 1。 */
  agentType?: 1 | 2;
};

/** On-disk shape of `~/.mobilework/experts/expert-meta.json`. */
type ExpertMetaFile = { schemaVersion: 1; experts: Record<string, ExpertMeta> };

/** 每个账号文件各自拥有缓存和写入队列；同一账号的工作区共享同一份元数据。 */
type MetaState<T> = { path: string; cache: Map<string, T> | null; loading: Promise<Map<string, T>> | null; writes: Promise<void> | null };
const expertStates = new Map<string, MetaState<ExpertMeta>>();
const toolStates = new Map<string, MetaState<ToolMeta>>();
function stateFor<T>(states: Map<string, MetaState<T>>, path: string): MetaState<T> {
  let state = states.get(path);
  if (!state) { state = { path, cache: null, loading: null, writes: null }; states.set(path, state); }
  return state;
}

/** Structural check for one persisted row (JSON.parse output is untyped). */
function isExpertMeta(value: unknown): value is ExpertMeta {
  if (typeof value !== "object" || value === null) return false;
  const hasRequired =
    "assetId" in value &&
    typeof value.assetId === "string" &&
    "assetName" in value &&
    typeof value.assetName === "string" &&
    "updatedAt" in value &&
    typeof value.updatedAt === "number";
  if (!hasRequired) return false;
  // memberIds 若存在必须是字符串数组，否则整行跳过（与字段损坏降级同口径）。
  const memberIds = (value as { memberIds?: unknown }).memberIds;
  return (
    memberIds === undefined ||
    (Array.isArray(memberIds) && memberIds.every((id) => typeof id === "string"))
  );
}

/** Parse a decoded expert-meta.json payload; malformed rows are skipped. */
function expertsFromUnknown(parsed: unknown): Map<string, ExpertMeta> {
  const map = new Map<string, ExpertMeta>();
  if (typeof parsed !== "object" || parsed === null || !("experts" in parsed)) return map;
  const experts: unknown = parsed.experts;
  if (typeof experts !== "object" || experts === null) return map;
  for (const [agentId, meta] of Object.entries(experts)) {
    if (isExpertMeta(meta)) map.set(agentId, meta);
  }
  return map;
}

/** Extract a Node-style error code without casts. */
function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

/**
 * Return the expert-meta map, lazily loading it from disk on first access.
 * NEVER rejects: any load failure resolves to an empty Map (memory-only
 * degradation), and that failure result is cached too — without it, every
 * access would re-read the disk, and concurrent registrations made during the
 * failure window would each mutate a private throwaway Map and silently
 * overwrite one another.
 */
function ensureExpertMetaLoaded(state: MetaState<ExpertMeta>): Promise<Map<string, ExpertMeta>> {
  if (state.cache) return Promise.resolve(state.cache);
  if (state.loading) return state.loading;

  const loading = (async (): Promise<Map<string, ExpertMeta>> => {
    try {
      const raw = await readFile(state.path, "utf8");
      return expertsFromUnknown(JSON.parse(raw));
    } catch (error) {
      // ENOENT (first run — nothing persisted yet) is expected, stay silent;
      // anything else (EACCES, EISDIR, corrupt JSON, …) is noteworthy.
      if (errorCode(error) !== "ENOENT") {
        console.warn("[mobilework-registry] failed to load expert-meta.json; using empty map", error);
      }
      return new Map();
    }
  })();
  state.loading = loading;
  loading
    .then((map) => {
      state.cache = map; // settle into cache on success AND failure
    })
    .finally(() => {
      state.loading = null; // clear the memo either way
    });
  return loading;
}

/**
 * Atomically rewrite expert-meta.json: `mkdir -p ~/.mobilework/experts` →
 * write a uniquely-suffixed tmp sibling → rename over the real path (a crash
 * mid-write then never leaves a truncated file; the suffix is defensive —
 * writes are already serialized). Catches ALL errors itself (warn only,
 * always resolves) — with the self-healing write chain this is the second
 * safety net against one failed write stalling persistence.
 */
async function persistExpertMetaFile(state: MetaState<ExpertMeta>, map: Map<string, ExpertMeta>): Promise<void> {
  try {
    const filePath = state.path;
    await mkdir(dirname(filePath), { recursive: true });
    const payload: ExpertMetaFile = {
      schemaVersion: 1,
      // Map materializes via fromEntries — JSON.stringify(Map) is always "{}".
      experts: Object.fromEntries(map),
    };
    const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    await rename(tmpPath, filePath);
  } catch (error) {
    console.warn("[mobilework-registry] failed to persist expert-meta.json", error);
  }
}

/**
 * Enqueue a persist of `map` on the self-healing write chain: the previous
 * link falls back to `Promise.resolve()` (first write — the chain is still
 * `null`, and a bare `.then` on it would throw TypeError) and is
 * `.catch(() => undefined)`-ed so a rejected earlier write cannot silently
 * skip every later link (persistence would stall permanently).
 */
function enqueueExpertMetaPersist(state: MetaState<ExpertMeta>, map: Map<string, ExpertMeta>): Promise<void> {
  const prev = (state.writes ?? Promise.resolve()).catch(() => undefined);
  const next = prev.then(() => persistExpertMetaFile(state, map));
  state.writes = next;
  return next;
}

/**
 * Register (or overwrite) the agentId → assetId/assetName mapping for a
 * summoned asset expert. Write-through: the CACHED Map instance is mutated in
 * place first (never replaced — replacing it would strand concurrent callers
 * holding the old instance reference, whose later persist would then rewrite
 * stale content and diverge file from cache), then the change is persisted
 * via the write chain. `memberIds` only applies to kind="group" registrations
 * (the team's static sub-agent ids; kept for the registration chain — the V1.0
 * payload no longer carries member lists). `agentType` (1=专家/默认, 2=数智员工)
 * is persisted only when 1 or 2 and flows into the report ExpertInfo.agentType.
 */
export async function registerExpertMeta(
  agentId: string,
  assetId: string,
  assetName: string,
  kind?: "expert" | "group",
  memberIds?: string[],
  agentType?: 1 | 2,
): Promise<void> {
  const state = stateFor(expertStates, mobileworkExpertMetaPath(undefined, serverEnvironment()));
  return withServerFiles(async () => {
  const map = await ensureExpertMetaLoaded(state);
  map.set(agentId, {
    assetId,
    assetName,
    updatedAt: Date.now(),
    ...(kind ? { kind } : {}),
    ...(kind === "group" && memberIds && memberIds.length > 0 ? { memberIds } : {}),
    ...(agentType === 1 || agentType === 2 ? { agentType } : {}),
  });
  await enqueueExpertMetaPersist(state, map);
  });
}

/**
 * Remove one agentId mapping, or — with `agentId` omitted — ALL mappings.
 * Same in-place-mutation + write-chain discipline as
 * {@link registerExpertMeta}.
 */
export async function clearExpertMeta(agentId?: string): Promise<void> {
  const state = stateFor(expertStates, mobileworkExpertMetaPath(undefined, serverEnvironment()));
  return withServerFiles(async () => {
  const map = await ensureExpertMetaLoaded(state);
  if (agentId === undefined) {
    map.clear();
  } else {
    map.delete(agentId);
  }
  await enqueueExpertMetaPersist(state, map);
  });
}

/* ------------------------------------------------------------------ *
 * Tool meta persistence — MCP serverName → connector asset identity
 * ------------------------------------------------------------------ */

/**
 * Asset identity of an MCP server / connector. The renderer registers one row
 * (via the server.ts tool-meta route) when it connects a connector, mapping the
 * connector id — which is written as the opencode MCP server name — to the
 * asset interface's assetId/assetName. The reporting plugin then turns a tool
 * id `sanitize(serverName)_<tool>` back into the asset id/name for mcpList.
 */
export type ToolMeta = {
  assetId: string;
  assetName: string;
  updatedAt: number;
};

/** On-disk shape of `~/.mobilework/experts/tool-meta.json` (next to expert-meta.json). */
type ToolMetaFile = { schemaVersion: 1; tools: Record<string, ToolMeta> };


/** Structural check for one persisted row (JSON.parse output is untyped). */
function isToolMeta(value: unknown): value is ToolMeta {
  if (typeof value !== "object" || value === null) return false;
  return (
    "assetId" in value &&
    typeof value.assetId === "string" &&
    "assetName" in value &&
    typeof value.assetName === "string" &&
    "updatedAt" in value &&
    typeof value.updatedAt === "number"
  );
}

/** Parse a decoded tool-meta.json payload; malformed rows are skipped. */
function toolsFromUnknown(parsed: unknown): Map<string, ToolMeta> {
  const map = new Map<string, ToolMeta>();
  if (typeof parsed !== "object" || parsed === null || !("tools" in parsed)) return map;
  const tools: unknown = parsed.tools;
  if (typeof tools !== "object" || tools === null) return map;
  for (const [serverName, meta] of Object.entries(tools)) {
    if (isToolMeta(meta)) map.set(serverName, meta);
  }
  return map;
}

/** Same never-rejecting lazy-load discipline as the expert-meta map. */
function ensureToolMetaLoaded(state: MetaState<ToolMeta>): Promise<Map<string, ToolMeta>> {
  if (state.cache) return Promise.resolve(state.cache);
  if (state.loading) return state.loading;

  const loading = (async (): Promise<Map<string, ToolMeta>> => {
    try {
      const raw = await readFile(state.path, "utf8");
      return toolsFromUnknown(JSON.parse(raw));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        console.warn("[mobilework-registry] failed to load tool-meta.json; using empty map", error);
      }
      return new Map();
    }
  })();
  state.loading = loading;
  loading
    .then((map) => {
      state.cache = map;
    })
    .finally(() => {
      state.loading = null; // clear the memo either way
    });
  return loading;
}

/** Atomically rewrite tool-meta.json (temp sibling + rename, same as expert-meta). */
async function persistToolMetaFile(state: MetaState<ToolMeta>, map: Map<string, ToolMeta>): Promise<void> {
  try {
    const filePath = state.path;
    await mkdir(dirname(filePath), { recursive: true });
    const payload: ToolMetaFile = {
      schemaVersion: 1,
      tools: Object.fromEntries(map),
    };
    const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    await rename(tmpPath, filePath);
  } catch (error) {
    console.warn("[mobilework-registry] failed to persist tool-meta.json", error);
  }
}

/** Enqueue a persist on the self-healing write chain (same as expert-meta). */
function enqueueToolMetaPersist(state: MetaState<ToolMeta>, map: Map<string, ToolMeta>): Promise<void> {
  const prev = (state.writes ?? Promise.resolve()).catch(() => undefined);
  const next = prev.then(() => persistToolMetaFile(state, map));
  state.writes = next;
  return next;
}

/**
 * Register (or overwrite) the mcpServerName → assetId/assetName mapping for a
 * connected connector. In-place cache mutation + chained persist, matching
 * {@link registerExpertMeta}.
 */
export async function registerToolMeta(
  serverName: string,
  assetId: string,
  assetName: string,
): Promise<void> {
  const state = stateFor(toolStates, mobileworkToolMetaPath(undefined, serverEnvironment()));
  return withServerFiles(async () => {
  const map = await ensureToolMetaLoaded(state);
  map.set(serverName, { assetId, assetName, updatedAt: Date.now() });
  await enqueueToolMetaPersist(state, map);
  });
}

/**
 * Remove one serverName mapping, or — with `serverName` omitted — ALL mappings.
 * 连接器断开/删除后清掉 serverName→assetId 行，避免残留导致复名误归因——渲染层断开时调
 * DELETE /tool-meta 清行（同 expert-meta 卸载清行）。Same in-place-mutation +
 * write-chain discipline as {@link registerToolMeta}.
 */
export async function clearToolMeta(serverName?: string): Promise<void> {
  const state = stateFor(toolStates, mobileworkToolMetaPath(undefined, serverEnvironment()));
  return withServerFiles(async () => {
  const map = await ensureToolMetaLoaded(state);
  if (serverName === undefined) {
    map.clear();
  } else {
    map.delete(serverName);
  }
  await enqueueToolMetaPersist(state, map);
  });
}
