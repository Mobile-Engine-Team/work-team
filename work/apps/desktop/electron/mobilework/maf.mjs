// MAF 旁路检测 API 的主进程接入（替换原 llm_shield V2 `/v2/moderate`）。
//
// 登录 token 只留在主进程：渲染层永远不持有凭证，只经 `maf:moderate` 通道请求，
// 由本模块用登录后获取的 OIDC access token（`Authorization: Bearer`）调用云端
// `MAF_URL` 下发的那条旁路检测接口（完整地址，当前为网关的 `/maf/chat/completions`）。
// 渲染层可读的配置经 `maf:config` 下发，只暴露「是否配置好 / 是否启用 / 处置方式 /
// fail-mode」等元信息。
//
// 送检语义：单轮、整段文本放 `request_body`（`llm_conversation_mode=1`），不携带上下文；
// 流式面不再送检（旁路 API 只有整段单次语义）。云端配置只用于总开关 / 四类送检开关，
// 缺失时保持 fail-close；mock 必须显式开启。

import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";

import { mobileworkRoot } from "@openwork/mobilework-paths";
import { DEFAULT_MAF_SCREENING, readMafFacets } from "@openwork/maf-shield/host-contract";
import { buildMafBypassRequest, toMafV2Response } from "@openwork/maf-shield/bypass";
import { createMafPolicyReader } from "@openwork/maf-shield/model-policy-fs";
import { defaultMafModelPolicy, isMafEnabledForProvider, isMafEnabledForUnknownProvider } from "@openwork/maf-shield/model-policy";
// 直接引 demo-env 而不是 runtime.mjs：后者 import 本模块（resolveMafUsername /
// resolveClientIp），从那里取会成环。
import { loadDemoEnvFile } from "../demo-env.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";
import { summarizeError, tracedEgress } from "./traced-fetch.mjs";
import { logMaf } from "./maf-log.mjs";

const BLOCK_ACTIONS = new Set(["block", "mask", "replace"]);
let executionBoundary = null;
const activeRequests = new Set();

export function setMafExecutionBoundary(boundary) { executionBoundary = boundary; }
export function revokeMafRequests() {
  for (const controller of activeRequests) controller.abort(new Error("内容审核所属身份已失效"));
}

function waitForRequest(pending, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(pending).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

/** @type {() => Promise<import("./maf-credentials.mjs").MafCloudConfig | null>} */
let resolveCloudConfig = async () => null;

/**
 * models.json 的绝对路径（逐模型 MAF 开关的唯一事实源）。
 *
 * 由主进程注入账号持久目录的路径解析器，换号即时换文件：dev 下 HOME 被重定向，不能用
 * `os.homedir()` 现算，否则会读到引擎进程那份而不是设置页写的那份。
 * @type {string}
 */
let modelsJsonPath = "";
/** @type {(() => string) | null} */
let resolveModelsPath = null;

/**
 * 逐模型开关的读取器，懒创建：按 mtime+size 缓存，设置页改完下一次送检即生效。
 * @type {(() => import("@openwork/maf-shield/model-policy").MafModelPolicy) | null}
 */
let readModelPolicy = null;

/** @param {string | (() => string)} file */
export function setMafModelsPath(file) {
  resolveModelsPath = typeof file === "function" ? file : null;
  const next = typeof file === "string" ? file : "";
  if (next === modelsJsonPath) return;
  modelsJsonPath = next;
  // 路径变了就必须换 reader：缓存是按文件的 mtime+size 建的，沿用旧 reader 会把
  // 上一个路径的策略当成新路径的（测试与多数据目录切换下都会读错开关）。
  readModelPolicy = null;
}

function modelPolicy() {
  if (resolveModelsPath) {
    const next = resolveModelsPath();
    if (next !== modelsJsonPath) {
      modelsJsonPath = next;
      readModelPolicy = null;
    }
  }
  if (!modelsJsonPath) {
    // 未注入路径时使用共享默认策略。
    return defaultMafModelPolicy();
  }
  readModelPolicy ??= createMafPolicyReader(modelsJsonPath);
  return readModelPolicy();
}

/**
 * 主进程装配登录生命周期拥有的配置解析器。
 * @param {() => Promise<import("./maf-credentials.mjs").MafCloudConfig | null>} resolver
 */
export function setMafConfigResolver(resolver) {
  resolveCloudConfig = resolver;
}

/**
 * 登录后获取的 OIDC access token 解析器（旁路检测 API 的 Bearer 凭证）。
 * 每次送检实时解析，登录/换号/登出后自然跟随，不在本模块缓存。
 * @type {() => Promise<string>}
 */
let resolveAccessToken = async () => "";

/** @param {(() => Promise<string> | string) | undefined} [resolver] */
export function setMafAccessTokenResolver(resolver = undefined) {
  resolveAccessToken = typeof resolver === "function"
    ? async () => {
      const token = await resolver();
      return typeof token === "string" ? token : "";
    }
    : async () => "";
}

// 仅本地审核策略读取环境文件；云端配置不走此路径。
let demoEnvCache;
function mafEnv(name) {
  const own = process.env[name];
  if (own !== undefined && own !== "") return own;
  demoEnvCache ??= loadDemoEnvFile();
  return demoEnvCache[name];
}

function envBool(name, fallback) {
  const raw = mafEnv(name);
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

function blockAction(name, fallback) {
  const raw = (mafEnv(name) ?? "").trim().toLowerCase();
  return BLOCK_ACTIONS.has(raw) ? raw : fallback;
}

function failMode() {
  return (mafEnv("MAF_FAIL_MODE") ?? "").trim().toLowerCase() === "open" ? "open" : "close";
}

/**
 * 旁路检测单次请求超时（毫秒）。默认 30s：与网关 `Service access timeout.` 对齐，
 * 实测审核类请求 p95 已到 11s 量级，10s 会频繁把正常慢请求打成 degraded。
 */
const DEFAULT_MAF_TIMEOUT_MS = 30_000;

function mafTimeoutMs() {
  return Number.parseInt(mafEnv("MAF_TIMEOUT_MS") ?? "", 10) || DEFAULT_MAF_TIMEOUT_MS;
}

/**
 * 当前登录用户名（OIDC/密码登录同口径）。
 * 优先 current-account.json（不依赖「记住我」，store.mjs 在登录/切换/注销时维护），
 * 回退 session.json（remember=true 的持久登录快照）。未登录返回空串。
 */
export function resolveMafUsername(identityDir = mobileworkRoot(os.homedir())) {
  const root = String(identityDir ?? "").trim();
  if (!root) return "";
  for (const file of ["current-account.json", "session.json"]) {
    try {
      const raw = readFileSync(path.join(root, file), "utf8");
      const username = JSON.parse(raw)?.account?.username;
      if (typeof username === "string" && username.trim().length > 0) return username.trim();
    } catch {
      // 文件不存在/损坏：试下一个来源
    }
  }
  return "";
}

/** 客户端本机 IP：第一个非内网 IPv4 地址；取不到返回空串。 */
export function resolveClientIp() {
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family === "IPv4" && !info.internal) return info.address;
    }
  }
  return "";
}

/** 渲染层可读的配置（无 apiKey）。 */
export async function getMafConfig(identityDir) {
  const boundary = executionBoundary;
  const identity = boundary?.capture();
  const mock = envBool("MAF_MOCK", false);
  const server = mock ? null : await resolveCloudConfig();
  boundary?.assertCurrent(identity);
  const enabled = server?.enabled ?? true;
  const configured = server !== null;
  // 输出面判 BLOCK 时整段拦下（渲染层据此给拒答/中断提示）。曾默认 replace，但
  // replace 的语义是「打码后照常展示」，永远走不到拦截，与合规要求不符；MAF 主动
  // 下发 REPLACE 决策的内容不受影响，仍照常展示。
  const outputAction = blockAction("MAF_BLOCK_ACTION_OUTPUT", "block");
  return {
    enabled,
    mock,
    configured,
    // 旁路检测 API 不使用 Scene / 上下文，字段保留只为兼容渲染层配置形状。
    scene: "",
    timeoutMs: mafTimeoutMs(),
    failMode: failMode(),
    identity: { username: resolveMafUsername(identityDir), clientIp: resolveClientIp() },
    blockActions: {
      input: blockAction("MAF_BLOCK_ACTION_INPUT", "block"),
      output: outputAction,
      // 思维链缺省跟随输出。
      reasoning: blockAction("MAF_BLOCK_ACTION_REASONING", outputAction),
    },
    // 旁路检测 API 只有「整段文本、单轮」语义：流式面不再送检（主进程也会短路），
    // 渲染层据此不装配流式输出门控，终稿由引擎插件 text.complete 兜底审核。
    facets: { ...readMafFacets(mafEnv, server?.screening), streamOutput: false, reasoning: false },
  };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isLogRecord(value) {
  return typeof value === "object" && value !== null;
}

/**
 * 云端配置没拉到（`resolveCloudConfig()` 返回 null）。
 *
 * 单独成类是为了让宿主审核路由（`main.mjs` 的 `/maf/moderate`）能把这种情况与
 * 「MAF 服务不可达」区分开：前者重试不会变好，引擎侧要立刻降级、并给用户一句
 * 「配置信息拉取失败，请重试」，而不是泛泛的「服务暂时不可用」。
 */
export class MafConfigUnavailableError extends Error {
  constructor() {
    super("MAF 云端配置不可用，请检查登录状态和网络后重试");
    this.name = "MafConfigUnavailableError";
  }
}

/** 本机开关拦下送检时的放行响应（与云端开关关掉时同一形状，判定为 PASS）。 */
function localBypassResponse(msgId) {
  return {
    ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "maf-local-disabled" },
    Result: { MsgID: msgId ?? "", Decision: { DecisionType: 1 }, RiskInfo: { Risks: [] } },
  };
}

/**
 * 代理一次 MAF 旁路检测（`POST {云端 MAF_URL}`，完整地址由云端下发）。
 *
 * - 地址：直接取云端 `MAF_URL`（完整旁路检测接口地址，如网关的 `/maf/chat/completions`），
 *   本地不派生、不写死；
 * - 凭证：登录后获取的 OIDC access token（`Authorization: Bearer`），主进程实时解析；
 * - 请求体：单轮、整段文本放 `request_body`，不携带 History / Scene / Extensions；
 * - 流式面（facet=streamOutput）：旁路 API 只有整段单次语义，直接本地放行、不出网；
 * - 响应：`attack=1` → BLOCK，`attack=0` → PASS；`errmsg` 非空 → throw（按 fail-mode 降级）。
 *
 * 失败（未配置 / 无登录态 / 超时 / 非 200 / errmsg）一律 throw，交由调用方按 fail-mode
 * 归一化降级。
 *
 * **本机逐模型开关是这里的第一道、也是最后一道闸门**：设置 → 模型页关掉总开关或某个
 * 模型的开关后，宿主在**拉云端配置之前**就放行——既不拉云、也不出网。理由：本机开关
 * 表达的是「这台机器不要送检」，它不该以「先联网取配置，再看云端有没有说关」为前提。
 * 云端总开关与四类开关仍在配置拿到之后生效（两层都在，任一层关掉即跳过）。
 *
 * 每次调用落一行日志（缓冲批量写 maf.log，见 maf-log.mjs），是观测「判决/耗时/抖动」
 * 的落盘点（引擎侧输入面由插件写 maf-engine.log）。
 *
 * @param {() => Promise<{ request: unknown, facet?: unknown, provider?: unknown }>} readBody
 * @param {{ signal?: AbortSignal, facet?: unknown, provider?: unknown, parentTraceparent?: string, expectedIdentity?: import("@openwork/types/execution-identity").ExecutionIdentity }} [options]
 *   provider：本次送检所用模型的 provider id。缺失 = 模型未知，按本机官方总开关
 *   处理（远控 prompt 不带 model、插件 reload 后补审、提示词润色通道都属此类）。
 */
export async function moderateFromRequest(readBody, options = {}) {
  const boundary = executionBoundary;
  const expectedIdentity = boundary?.capture();
  const input = await readBody();
  boundary?.assertCurrent(expectedIdentity);
  return moderate(input.request, { ...options, facet: input.facet, provider: input.provider, expectedIdentity });
}

/**
 * @param {unknown} request
 * @param {{ signal?: AbortSignal, facet?: unknown, provider?: unknown, parentTraceparent?: string, expectedIdentity?: import("@openwork/types/execution-identity").ExecutionIdentity }} [options]
 */
export async function moderate(request, { signal, facet, provider, parentTraceparent, expectedIdentity } = {}) {
  const boundary = executionBoundary;
  const identity = expectedIdentity ?? boundary?.capture();
  const owner = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
  const assertCurrent = () => {
    boundary?.assertCurrent(identity);
    requestSignal.throwIfAborted();
  };
  assertCurrent();
  activeRequests.add(owner);
  try {
  const requestRecord = isLogRecord(request) ? request : {};
  const message = isLogRecord(requestRecord.Message) ? requestRecord.Message : {};
  // 老的主进程调用（如提示词润色）可由角色/流式标记确定类别；插件必须显式传类别，
  // 因为子代理输入、工具和终稿都使用 assistant 角色。
  const category = facet ?? (requestRecord.UseStream === 1 || requestRecord.UseStream === 2
    ? "streamOutput" : message.Role === "user" ? "input" : "output");
  if (typeof category !== "string" || !Object.hasOwn(DEFAULT_MAF_SCREENING, category)) {
    throw new Error("MAF 送检类别无效");
  }
  const policy = modelPolicy();
  const locallyEnabled = typeof provider === "string" && provider.length > 0
    ? isMafEnabledForProvider(policy, provider)
    : isMafEnabledForUnknownProvider(policy);
  if (!locallyEnabled) {
    logMaf("INFO", `local-disabled provider=${typeof provider === "string" ? provider : "?"} facet=${category} → 未拉取云端配置、未出网`);
    return localBypassResponse(requestRecord.MsgID);
  }

  const config = await waitForRequest(resolveCloudConfig(), requestSignal);
  assertCurrent();
  if (!config) throw new MafConfigUnavailableError();
  if (!config.enabled || !config.screening[category]) return localBypassResponse(requestRecord.MsgID);

  const content = typeof message.Content === "string" ? message.Content : "";
  const preview = content.length > 60 ? `${content.slice(0, 60)}…` : content;
  const meta = `role=${message.Role ?? "?"} facet=${category} preview="${preview}"`;

  // 旁路检测 API 只有「整段文本、单轮」语义：流式面不再送检（避免把增量片段当整段审）。
  if (category === "streamOutput") {
    logMaf("INFO", `${meta} → stream-skipped（旁路检测不支持流式送检，本地放行）`);
    return localBypassResponse(requestRecord.MsgID);
  }

  // 没有可审文本不产生送检流量（避免把空文本送进服务端得到 Not any question）。
  if (content.trim().length === 0) return localBypassResponse(requestRecord.MsgID);

  // 旁路检测地址由云端 MAF_URL 直接给出（完整接口地址），配置已校验过 URL 合法性。
  const endpoint = config.url;
  const token = await waitForRequest(resolveAccessToken(), requestSignal);
  assertCurrent();
  if (!token) throw new Error("MAF 登录态不可用，无法送检");

  const timeoutMs = mafTimeoutMs();
  const abortSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(timeoutMs)]);
  const extensions = isLogRecord(requestRecord.Extensions) ? requestRecord.Extensions : {};
  const requestBody = JSON.stringify(buildMafBypassRequest(content));
  const startedAt = Date.now();
  return await tracedEgress(
    {
      spanName: "mobile_work.maf.moderate",
      attributes: {
        "maf.facet": category,
        "maf.content_chars": content.length,
        "maf.session_id": extensions.session_id,
        "maf.run_id": extensions.run_id,
        "gen_ai.provider.name": provider,
        "input.value": requestBody,
        "input.mime_type": "application/json",
      },
    },
    async (spanScope) => {
      try {
        assertCurrent();
        const resp = await requestIntranet(endpoint, {
          method: "POST",
          headers: spanScope.withHeaders({
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          }),
          body: requestBody,
          signal: abortSignal,
          redirect: "error",
        });
        try { assertCurrent(); }
        catch (error) { await resp.body?.cancel().catch(() => {}); throw error; }
        spanScope.setHttpStatus(resp.status);
        if (!resp.ok) {
          throw new Error(`MAF bypass bad response code: ${resp.status}`);
        }
        const json = await resp.json();
        assertCurrent();
        const response = toMafV2Response(json, typeof requestRecord.MsgID === "string" ? requestRecord.MsgID : "");
        const attack = Number(json?.attack);
        const categoryId = json?.category;
        const reason = typeof json?.reason === "string" ? json.reason : "";
        spanScope.setAttributes({
          "maf.attack": attack,
          "maf.category_id": categoryId === undefined || categoryId === null ? undefined : String(categoryId),
        });
        spanScope.log("maf.moderate", {
          "event.name": "maf.moderate",
          "maf.facet": category,
          "maf.attack": attack,
          "maf.category_id": categoryId,
          "maf.reason": reason,
          "maf.content_chars": content.length,
          "maf.session_id": extensions.session_id,
          "maf.run_id": extensions.run_id,
          "gen_ai.provider.name": provider,
        });
        logMaf("INFO", `${meta} → attack=${Number.isFinite(attack) ? attack : "?"} category=${categoryId ?? "?"} reason="${reason}" ${Date.now() - startedAt}ms`);
        return response;
      } catch (error) {
        // 与 span 的 exception/status 同口径：把 fetch failed 背后的真实网络原因
        // （ENOTFOUND/ECONNREFUSED/超时等）写进日志与属性，避免只有一句 fetch failed。
        const errorSummary = summarizeError(error);
        spanScope.log("maf.moderate.error", {
          "event.name": "maf.moderate.error",
          "maf.facet": category,
          "error.type": error instanceof Error ? error.name : "Error",
          "error.message": errorSummary,
          "maf.session_id": extensions.session_id,
          "maf.run_id": extensions.run_id,
          "gen_ai.provider.name": provider,
        });
        logMaf("ERROR", `${meta} → error: ${errorSummary} ${Date.now() - startedAt}ms`);
        throw error;
      }
    },
    // 引擎经宿主桥注入的 run trace 上下文：MAF span 挂到引擎 session trace 下
    // （同一条链路）；缺失/非法时 traced-fetch 自动退回独立 root trace。
    { parentTraceparent },
  );
  } finally {
    activeRequests.delete(owner);
  }
}
