// 渲染层 MAF 运行时：读取（经桌面主进程桥下发的）配置，装配 ModerateClient。
//
// 传输选择：
//   - 桌面 + 已配置 + 非 mock → bridgeTransport（密钥留主进程，经 maf:moderate 代理）
//   - mock（显式 MAF_MOCK）→ mockTransport（内置演示规则，mock-first 联调）
//   - web 无桥 → 暂用 mock（host 代理留待后续）
//
// fail-close 等策略由共享包 ModerateClient 承担；本模块只负责「装配」与「配置分发」。

import {
  ContentType,
  ModerateClient,
  UseStream,
  defaultMafModelPolicy,
  buildExtensions,
  mockTransport,
  parseMafModelPolicy,
  type BlockAction,
  type FailMode,
  type MafModelPolicy,
  type ModerateFacet,
  type ModerateTransport,
  type ModerateV2Request,
  type ModerateV2Response,
} from "@openwork/maf-shield";
import { listModelsWithState } from "@/react-app/domains/auth/mobilework-client";
import { captureIdentityGuard, getIdentitySnapshot, subscribeIdentitySnapshot, subscribeIdentityRevocation, type ScopedRequestOptions } from "@/app/lib/execution-identity";
import { sameExecutionIdentity } from "@openwork/types/execution-identity";
import { useMafConnectionStore } from "./maf-connection-store";
import { readMafFacets, type MafFacets, type MafGate } from "@openwork/maf-shield/host-contract";
import {
  logDebug,
  stringifyDetail,
} from "@/react-app/domains/settings/mobilework/debug-log/debug-log-store";

/** 用户溯源信息：主进程从 session.json（OIDC/密码登录同口径）与本机网卡读出，
 *  经 maf:config 下发，组装进审核请求的 user_custom_info。 */
export interface MafIdentity {
  username: string;
  clientIp: string;
}

export interface MafConfig {
  enabled: boolean;
  mock: boolean;
  configured: boolean;
  scene: string;
  timeoutMs: number;
  failMode: FailMode;
  blockActions: Record<Exclude<ModerateFacet, "tool">, BlockAction>;
  facets: MafFacets;
  /** 可选：缺省/无桥时不带 user_custom_info。 */
  identity?: MafIdentity;
}

/** 输出控制器装配与快照门控共用此判定，最终输出开关不参与流式门控。 */
export function isMafStreamEnabled(config: MafConfig): boolean {
  return config.enabled && (config.facets.streamOutput || config.facets.reasoning);
}

const DEFAULT_CONFIG: MafConfig = {
  enabled: true,
  mock: false,
  configured: false,
  scene: "",
  timeoutMs: 10_000,
  failMode: "close",
  blockActions: { input: "block", output: "block", reasoning: "block" },
  facets: readMafFacets(() => undefined),
};

// mock-first 演示规则：命中即拦截 / 替换，方便无真 MAF 时跑通全链路。
const DEMO_MOCK_RULES = {
  炸弹: { label: "暴恐" },
  制造炸弹: { label: "暴恐" },
  废物: { action: "replace" as const, label: "辱骂" },
  傻子: { action: "replace" as const, label: "辱骂" },
};

type Bridge = {
  invoke: (action: string, payload?: unknown, context?: ScopedRequestOptions) => Promise<unknown>;
  /** 主进程广播的跨进程降级集合（见 installMafSessionDegradeSync）。 */
  onMafSessionDegraded?: (callback: (payload: { sessions?: unknown; identity?: unknown }) => void) => () => void;
};

function bridge(): Bridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK__?: Bridge }).__MOBILEWORK__;
  return b && typeof b.invoke === "function" ? b : null;
}

function isFailure(value: unknown): value is { ok: false; error?: string } {
  return typeof value === "object" && value !== null && "ok" in value && (value as { ok: unknown }).ok === false;
}

/** 经桥代理 MAF 的传输器；主进程把 throw 归一为 {ok:false}，此处还原为 throw。
 *
 *  gate（送检类别 + 当前模型 provider）原样转给主进程：宿主据此在本机开关关掉时
 *  不拉云端配置、不出网（见 apps/desktop 的 maf.mjs）。 */
function bridgeTransport(b: Bridge): ModerateTransport {
  const assertCurrent = captureIdentityGuard();
  const identity = getIdentitySnapshot().identity;
  return {
    async moderate(request, gate) {
      assertCurrent();
      const result = await b.invoke("maf:moderate", { request, facet: gate?.facet, provider: gate?.provider }, identity ? { expectedIdentity: identity } : undefined);
      assertCurrent();
      if (isFailure(result)) throw new Error(result.error ?? "MAF bridge error");
      return result as ModerateV2Response;
    },
  };
}

/** web/dev 无桥时，可用 VITE_MAF_MOCK=1 打开 mock 网关做联调。 */
function webFallbackConfig(): MafConfig {
  const mockOn = import.meta.env.VITE_MAF_MOCK === "1" || import.meta.env.VITE_MAF_MOCK === "true";
  return { ...DEFAULT_CONFIG, enabled: mockOn, mock: true };
}

/** 读取生效配置。桌面经桥；web/无桥回退（默认禁用，VITE_MAF_MOCK 可开 mock）。 */
// 云端总开关与身份由主进程持有，每次发送读取，避免换号后沿用旧账号的关闭状态。
// 逐模型策略仍做 30s 缓存，设置页保存时主动失效。
const RUNTIME_CACHE_TTL_MS = 30_000;
let mafModelPolicyCache: { at: number; value: MafModelPolicy } | null = null;

/** 设置变更（模型列表 / 官方 MAF 开关保存）后调用，下一次发送立即重读配置。 */
export function invalidateMafRuntimeCache(): void {
  policyRevision++;
  mafModelPolicyCache = null;
}
let policyRevision = 0;
subscribeIdentityRevocation(invalidateMafRuntimeCache);

/**
 * 把本会话的「关闭校验」同步给其它送检点。
 *
 * 用户在「MAF 不可用」暂停流程里确认担责（disableMafForSession）后，引擎插件
 * （另一进程的四个送检面）也必须一并跳过——否则重发的输入会在插件侧再次
 * fail-close。主进程把这条记进共享日志（maf-session-degrade.ndjson），插件读
 * 同一份文件。
 */
export function publishMafSessionDegraded(sessionId: string): void {
  const b = bridge();
  if (!b || sessionId.length === 0) return;
  const identity = getIdentitySnapshot().identity;
  try {
    void Promise.resolve(b.invoke("maf:degrade-session", { sessionId }, identity ? { expectedIdentity: identity } : undefined)).catch(() => undefined);
  } catch {
    // 桥不可用：本进程内的降级仍然生效，只是另一进程看不到。
  }
}

let sessionDegradeSyncInstalled = false;

/**
 * 订阅主进程广播的跨进程「已关闭校验」会话集合（幂等），并用一次拉取对齐「广播
 * 早于订阅」的窗口。
 *
 * 装上之后，`shouldGate` 会在该会话的**下一次送检之前**就返回 false。没有桌面桥
 * （web/测试）时静默跳过，退回各自判定。
 */
export function installMafSessionDegradeSync(): void {
  if (sessionDegradeSyncInstalled) return;
  const b = bridge();
  if (!b) return;
  sessionDegradeSyncInstalled = true;
  const apply = (sessions: unknown): void => {
    if (!Array.isArray(sessions)) return;
    useMafConnectionStore
      .getState()
      .markSessionsDegraded(sessions.filter((id): id is string => typeof id === "string"));
  };
  b.onMafSessionDegraded?.((payload) => {
    const current = getIdentitySnapshot();
    if (current.phase === "idle" && current.identity && sameExecutionIdentity(payload.identity, current.identity)) apply(payload.sessions);
  });
  const refresh = () => {
    if (getIdentitySnapshot().phase !== "idle") return;
    const assertCurrent = captureIdentityGuard();
    const identity = getIdentitySnapshot().identity;
    try {
    void Promise.resolve(b.invoke("maf:degraded-sessions", undefined, identity ? { expectedIdentity: identity } : undefined))
      .then((result) => {
        assertCurrent();
        if (typeof result === "object" && result !== null && "sessions" in result) {
          apply((result as { sessions?: unknown }).sessions);
        }
      })
      .catch(() => undefined);
  } catch {
    // 桥不可用（web/测试替身）：退回各自判定。
  }
  };
  subscribeIdentitySnapshot(refresh);
  refresh();
}

export async function loadMafConfig(): Promise<MafConfig> {
  const assertCurrent = captureIdentityGuard();
  const b = bridge();
  if (!b) return webFallbackConfig();
  try {
    const raw = await b.invoke("maf:config");
    assertCurrent();
    if (isFailure(raw) || typeof raw !== "object" || raw === null) return DEFAULT_CONFIG;
    return { ...DEFAULT_CONFIG, ...(raw as Partial<MafConfig>) };
  } catch {
    assertCurrent();
    return DEFAULT_CONFIG;
  }
}

/**
 * 读取逐模型 MAF 开关（设置页 → models.json），与 opencode 插件用的是同一份状态：
 * 官方（内置）模型走 officialMaf 总开关，用户自建模型各自带 mafEnabled。
 *
 * 读失败时使用共享默认策略。
 */
export async function loadMafModelPolicy(): Promise<MafModelPolicy> {
  const assertCurrent = captureIdentityGuard();
  const revision = policyRevision;
  if (mafModelPolicyCache && Date.now() - mafModelPolicyCache.at < RUNTIME_CACHE_TTL_MS) {
    return mafModelPolicyCache.value;
  }
  const value = await loadMafModelPolicyUncached();
  assertCurrent();
  if (revision === policyRevision) mafModelPolicyCache = { at: Date.now(), value };
  return value;
}

/** Invalidate and reload as one publication step for live output controllers. */
export function refreshMafModelPolicy(): Promise<MafModelPolicy> {
  invalidateMafRuntimeCache();
  return loadMafModelPolicy();
}

async function loadMafModelPolicyUncached(): Promise<MafModelPolicy> {
  try {
    const state = await listModelsWithState();
    // 内置模型由官方总开关控制；自定义模型交给共享策略解析。
    return parseMafModelPolicy({
      officialMaf: state.officialMaf,
      models: state.models.filter((model) => !model.builtin),
    });
  } catch {
    return defaultMafModelPolicy();
  }
}

/** 摘要一次 moderate 请求(角色 + 内容预览 + 场景 + 流式标记),仅用于调试日志。 */
function summarizeMafRequest(request: ModerateV2Request): string {
  const role = request.Message?.Role ?? "?";
  const content = request.Message?.Content ?? "";
  const preview = content.length > 60 ? `${content.slice(0, 60)}…` : content;
  const stream = request.UseStream ? " stream" : "";
  const scene = request.Scene ? ` scene=${request.Scene}` : "";
  return `${role}${stream}${scene}: ${preview}`;
}

/** 摘要一次 moderate 响应(判定类型 / 降级 / 命中标签),仅用于调试日志。 */
function summarizeMafResponse(response: ModerateV2Response): string {
  const result = response.Result;
  const decision = result?.Decision?.DecisionType;
  const degraded = result?.Degraded ? " degraded" : "";
  const labels = result?.RiskInfo?.Risks?.map((r) => r.Label).filter(Boolean) ?? [];
  const hit = labels.length ? ` hit=[${labels.join(",")}]` : "";
  return `decision=${decision ?? "?"}${degraded}${hit}`;
}

/**
 * 给传输器套一层调试日志:每次 moderate 记录请求摘要、结果/异常与耗时到 "maf" 分类。
 * 未启用调试日志时 logDebug 自身 no-op,这里的封装开销可忽略。
 */
function withMafLogging(transport: ModerateTransport, kind: "bridge" | "mock"): ModerateTransport {
  return {
    async moderate(request, gate) {
      const started = Date.now();
      try {
        const response = await transport.moderate(request, gate);
        logDebug(
          "maf",
          "info",
          `[${kind}] ${summarizeMafRequest(request)} → ${summarizeMafResponse(response)} · ${Date.now() - started}ms`,
          stringifyDetail({ request, response }),
        );
        return response;
      } catch (err) {
        logDebug(
          "maf",
          "error",
          `[${kind}] ${summarizeMafRequest(request)} → 异常 · ${Date.now() - started}ms`,
          stringifyDetail({ request, error: err instanceof Error ? err.message : String(err) }),
        );
        throw err;
      }
    },
  };
}

/** 依配置装配 ModerateClient（选择 transport + fail-mode）。
 *
 *  `gate` 是实例级的送检身份（类别 + 模型 provider），流式送检固定用它；一次性审核
 *  （探活）在未显式传 gate 时用它兜底。模型 provider 由调用方按会话实时解析。 */
export function createMafClient(config: MafConfig, gate?: MafGate): ModerateClient {
  const b = bridge();
  if (config.mock || !b) {
    const base = mockTransport({ rules: DEMO_MOCK_RULES });
    return new ModerateClient({ transport: withMafLogging(base, "mock"), failMode: config.failMode, ...(gate ? { gate } : {}) });
  }
  const base = bridgeTransport(b);
  return new ModerateClient({ transport: withMafLogging(base, "bridge"), failMode: config.failMode, ...(gate ? { gate } : {}) });
}

/**
 * 探活：拿一段无害文本打一次 MAF，「重新连接」用。通则 true。
 * 与 MafOutputController.probe 同一口径（降级判定即没连上；"ping" 正常不会被判违规），
 * 供输出门控未装配、没有 controller 可探活时用。
 * role 用 assistant——"ping" 不是用户手打文本，role=user 只送手打内容。
 */
export async function probeMafConnection(config: MafConfig): Promise<boolean> {
  const extensions = buildExtensions({
    ip: config.identity?.clientIp,
    username: config.identity?.username,
  });
  const facet = isMafStreamEnabled(config) ? "streamOutput"
    : config.facets.input ? "input" : config.facets.tool || config.facets.toolOutput ? "tool" : "output";
  // 探活不带模型身份：拿不到 provider 时由宿主按本机官方总开关处理。
  const client = createMafClient(config, { facet });
  const verdict = await client.moderate({
    Message: { Role: "assistant", Content: "ping", ContentType: ContentType.TEXT },
    ...(config.scene ? { Scene: config.scene } : {}),
    ...(extensions ? { Extensions: extensions } : {}),
    UseStream: UseStream.NONE,
  });
  return verdict.reason !== "degraded";
}
