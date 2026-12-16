import type { ModelRef, ProviderListItem } from "../../../app/types";
import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import type { ModelAuth } from "../auth/mobilework-client";
import type { WorkspaceOpencodeAuth } from "../../../app/lib/workspace-endpoint";
import { sleep } from "../../../app/lib/backoff";
import { getConnectedProviderItems } from "./provider-list-query";

export { resolveWorkspaceModelSelection } from "./workspace-model-selection";

export type WorkspaceModelReadinessStatus =
  | "loading"
  | "retrying"
  | "ready"
  | "empty"
  | "auth-required"
  | "unreachable";

export type WorkspaceModelReadinessFailure = Exclude<
  WorkspaceModelReadinessStatus,
  "loading" | "retrying" | "ready"
>;

export type WorkspaceModelReadinessFailureReason =
  | "workspace-empty"
  | "provider-auth"
  | "worker-auth"
  | "runtime-incomplete"
  | "unreachable";

export type WorkspaceModelRuntimeOption = ModelRef & {
  title: string;
  providerName: string;
  /**
   * 引擎该模型的原始元数据（capabilities / variants …）。行为档位下拉与附件
   * 直传判定共用这一份，不再各自再拉一次 /provider。
   *
   * catalog 读（纯本地配置）没有引擎元数据 —— 消费方必须能处理 undefined：
   * 行为档位退化为默认档、附件判定退化为「落盘 + 路径」（见
   * resolveModelInputCaps 的保守回退）。
   */
  metadata?: WorkspaceModelOptionMetadata;
};

/** 引擎模型对象：/provider 响应里 models 表的取值（capabilities / variants …）。 */
export type WorkspaceModelOptionMetadata = ProviderListItem["models"][string];

/**
 * 模型准备的用途。
 * - `runtime`（默认）：本地配置投影 + 引擎 `provider.list` 校验，与历史行为一致。
 * - `catalog`：只读本地配置，**零引擎请求**。用于启动门控与工作区就绪展示，
 *   使「启动应用 / 打开会话页」不再为了模型列表初始化目录实例。
 *   发送路径必须用 `runtime`（附件能力与行为档位依赖引擎元数据）。
 */
export type WorkspaceModelPurpose = "catalog" | "runtime";

export const WORKSPACE_MODEL_PURPOSES: readonly WorkspaceModelPurpose[] = [
  "catalog",
  "runtime",
];

/**
 * 在飞去重表的键。同一工作区的 catalog 读与 runtime 读必须互不吞噬：
 * 目录展示（catalog）在飞时发送路径（runtime）不得拿到 catalog 的结果。
 */
export function workspaceModelPrepareKey(
  workspaceId: string,
  purpose: WorkspaceModelPurpose,
): string {
  return `${workspaceId}:${purpose}`;
}

/**
 * loader 只需要 endpoint 的三个字段，故这里收窄到结构类型，不引入 endpoint 的
 * 构造职责（`ResolvedWorkspaceEndpoint` 天然满足）。收窄的第二个作用是让「调用方
 * 已经解析过的端点」可以原样传进来，而不必再走一次解析。
 */
export type WorkspaceModelEndpointRef = {
  assertCurrent?: () => void;
  opencodeBaseUrl: string;
  opencodeDirectory: string;
  opencodeAuth?: WorkspaceOpencodeAuth;
};

/**
 * prepareWorkspaceModels 的入参。
 *
 * `endpoint` 是**可选**的显式端点：发送路径在动作一开始就同步解析过一次
 * （`prepareFirstSend` 的 `connection lost` 前置校验），把它传进来可避免一次
 * 「同一逻辑动作内的两次解析」——后者会各自读不同的时间点，端点 ref 在两次解析
 * 之间被断开态清空（`use-refresh-route-state.ts` 的 disconnected 分支）时，发送
 * 会在 loader 里抛 `Workspace model runtime is unreachable`，而调用方明明刚校验
 * 过端点有效。
 *
 * 不传时保持历史语义：由 loader 现场解析（目录展示、就绪 effect 用这条）。
 */
export type WorkspaceModelPrepareOptions = {
  purpose?: WorkspaceModelPurpose;
  endpoint?: WorkspaceModelEndpointRef | null;
  force?: boolean;
  /** 已有就绪列表时在后台换成新结果，中间不把状态打成加载中。 */
  preserveReady?: boolean;
};

export type WorkspaceModelLoadResult = {
  options: WorkspaceModelRuntimeOption[];
  runtimeDefault: ModelRef | null;
  emptyKind?: WorkspaceModelReadinessFailure;
  failureReason?: WorkspaceModelReadinessFailureReason;
  retryable?: boolean;
  error?: string;
};

export type WorkspaceModelReadinessSnapshot = {
  workspaceId: string;
  status: WorkspaceModelReadinessStatus;
  options: WorkspaceModelRuntimeOption[];
  runtimeDefault: ModelRef | null;
  /**
   * 本次读取**请求**的用途（也是 options 的来源口径）：
   * - `catalog` 只证明「本地配置可见」，按约定不得满足 runtime 读的复用条件；
   * - `runtime` 表示引擎已校验过这组模型。
   *
   * 一处需要留意的偏差：远端工作区 / 无本地 bridge 时本地配置回答不了，catalog 请求
   * 会退化为 runtime 读（见 loadWorkspaceModels 的早退）。此时 options 仍带引擎元数据，
   * 但快照仍记为 `catalog` —— 这是**保守**方向（发送路径会按「未校验」再读一次），
   * 不会把未校验的结论当成已验证。
   */
  purpose: WorkspaceModelPurpose;
  attempt: number;
  maxRetries: number;
  nextRetryAt: number | null;
  error: string | null;
  failureReason: WorkspaceModelReadinessFailureReason | null;
};

export type WorkspaceModelLoadContext = {
  attempt: number;
  signal: AbortSignal;
  /** 本次读取的用途；由 coordinator 注入并记录进快照（单一来源，见 loadWorkspaceModels）。 */
  purpose: WorkspaceModelPurpose;
};

export type WorkspaceModelLoader = (
  context: WorkspaceModelLoadContext,
) => Promise<WorkspaceModelLoadResult>;

export function workspaceRuntimeModels(
  value: ProviderListResponse,
): WorkspaceModelLoadResult {
  // 形状校验：拿到「不像 provider.list 响应」的载荷时显式失败，而不是让
  // `value.all.some(...)` 抛 TypeError。后者会被 classifyWorkspaceModelFailure
  // 归成 `unreachable`，把一次契约/shape 问题伪装成「模型运行时不可达」，误导
  // 用户与排查方向（服务端切片契约对非 provider-list 形状的载荷明确按原样透传，
  // 见 packages/types/src/provider-slice.mjs，故这一层必须自己兜住）。
  const all = value?.all;
  if (!Array.isArray(all)) {
    throw new Error("provider.list response is missing the `all` provider list");
  }
  const providers = getConnectedProviderItems({
    all,
    connected: Array.isArray(value.connected) ? value.connected : [],
    default: value.default ?? {},
  });
  const options: WorkspaceModelRuntimeOption[] = providers.flatMap((provider) =>
    Object.entries(provider.models ?? {}).map(([modelID, model]) => ({
      providerID: provider.id,
      modelID,
      title: model.name || modelID,
      providerName: provider.name || provider.id,
      metadata: model,
    })),
  );
  let runtimeDefault: ModelRef | null = null;
  for (const provider of providers) {
    const modelID = value.default?.[provider.id];
    if (modelID && provider.models?.[modelID]) {
      runtimeDefault = { providerID: provider.id, modelID };
      break;
    }
  }
  const emptyKind: "empty" | "auth-required" = all.some(
    (provider) => Object.keys(provider.models ?? {}).length > 0,
  )
    ? "auth-required"
    : "empty";
  const failureReason: WorkspaceModelReadinessFailureReason =
    emptyKind === "auth-required" ? "provider-auth" : "workspace-empty";
  return {
    options,
    runtimeDefault,
    ...(options.length === 0
      ? {
          emptyKind,
          failureReason,
        }
      : {}),
  };
}

export type WorkspaceConfiguredModel = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  enabled: boolean;
  auth?: ModelAuth;
  /**
   * 官方/云端目录条目（主进程的进程内目录，可能是 models.dev 官方目录，也可能是
   * 登录后拉取的云端模型目录）。它们的凭据只存在于主进程：`models:list` 返回前由
   * `store.mjs` 的 `redactRemoteModel` 把 appId/appKey/apiKey/apiSecret 全部抹空，
   * MoMA 类条目更是只有登录态 bearer、本就没有静态凭据。**因此渲染层看不到凭据
   * 不等于模型不可用。**
   */
  officialRemote?: boolean;
  limit?: {
    input?: number;
    output?: number;
  };
};

export type WorkspaceModelRuntimeReader = (
  context: WorkspaceModelLoadContext,
) => Promise<WorkspaceModelLoadResult>;

export type WorkspaceModelPreparationInput = {
  workspaceId: string;
  workspaceKind: "local" | "remote";
  workspaceRoot: string;
  hasLocalBridge: boolean;
  readRuntime: WorkspaceModelRuntimeReader;
  listConfiguredModels?: () => Promise<WorkspaceConfiguredModel[]>;
  /** 只读当前宿主原生模型配置，无凭据、不访问引擎；远端工作区不用它。 */
  listNativeCatalog?: () => Promise<WorkspaceModelRuntimeOption[]>;

};

type ReadinessCoordinatorOptions = {
  retryDelaysMs?: readonly number[];
  now?: () => number;
  wait?: (delayMs: number, signal: AbortSignal) => Promise<void>;
};

const DEFAULT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;

function initialSnapshot(
  workspaceId: string,
  maxRetries: number,
  purpose: WorkspaceModelPurpose,
): WorkspaceModelReadinessSnapshot {
  return {
    workspaceId,
    status: "loading",
    options: [],
    runtimeDefault: null,
    purpose,
    attempt: 0,
    maxRetries,
    nextRetryAt: null,
    error: null,
    failureReason: null,
  };
}

function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const value = Reflect.get(error, "status");
  return typeof value === "number" ? value : null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    const serialized = JSON.stringify(error);
    return serialized && serialized !== "{}" ? serialized : "Model runtime is unreachable";
  } catch {
    return "Model runtime is unreachable";
  }
}

export function classifyWorkspaceModelError(
  error: unknown,
): WorkspaceModelReadinessFailure {
  return classifyWorkspaceModelFailure(error).status;
}

export function classifyWorkspaceModelFailure(error: unknown): {
  status: WorkspaceModelReadinessFailure;
  failureReason: WorkspaceModelReadinessFailureReason;
} {
  const status = errorStatus(error);
  const message = errorMessage(error).toLowerCase();
  if (status === 401 || status === 403) {
    return { status: "auth-required", failureReason: "worker-auth" };
  }
  if (
    /unauthori[sz]ed|forbidden|auth(?:entication)?|api[ _-]?key|bearer|token/.test(message)
  ) {
    return { status: "auth-required", failureReason: "provider-auth" };
  }
  if (/no models?|provider.+not configured|empty provider/.test(message)) {
    return { status: "empty", failureReason: "workspace-empty" };
  }
  return { status: "unreachable", failureReason: "unreachable" };
}

function defaultFailureReason(
  status: WorkspaceModelReadinessFailure,
): WorkspaceModelReadinessFailureReason {
  if (status === "auth-required") return "provider-auth";
  if (status === "empty") return "workspace-empty";
  return "unreachable";
}

// Coordinator 语义:abort 时静默结束等待(不向外抛 AbortError),由 prepare 循环
// 按 isCurrent 收尾 —— 与共享 sleep 的 reject-on-abort 之间只差这一层吞没。
function waitWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  return sleep(delayMs, signal).catch(() => undefined);
}

export class WorkspaceModelReadinessCoordinator {
  private readonly retryDelaysMs: readonly number[];
  private readonly now: () => number;
  private readonly wait: (delayMs: number, signal: AbortSignal) => Promise<void>;
  private readonly snapshots = new Map<string, WorkspaceModelReadinessSnapshot>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(options: ReadinessCoordinatorOptions = {}) {
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? waitWithAbort;
  }

  getSnapshot(workspaceId: string): WorkspaceModelReadinessSnapshot {
    const existing = this.snapshots.get(workspaceId);
    if (existing) return existing;
    // 尚无任何读取：按最弱的 catalog 记账（只有本地配置可展示，未经引擎校验）。
    const initial = initialSnapshot(workspaceId, this.retryDelaysMs.length, "catalog");
    this.snapshots.set(workspaceId, initial);
    return initial;
  }

  subscribe(workspaceId: string, listener: () => void): () => void {
    const listeners = this.listeners.get(workspaceId) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(workspaceId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(workspaceId);
    };
  }

  cancel(workspaceId: string): void {
    this.controllers.get(workspaceId)?.abort();
    this.controllers.delete(workspaceId);
  }

  invalidate(workspaceId: string, options?: { preserveInFlight?: boolean }): boolean {
    // 恢复通知可由本次模型请求同步触发；已有准备会读回真实结果，不能取消它，
    // 否则发送方拿到重置后的 loading 快照并误报失败。配置变更仍可显式取消。
    if (options?.preserveInFlight && this.controllers.has(workspaceId)) return false;
    this.cancel(workspaceId);
    this.update(initialSnapshot(workspaceId, this.retryDelaysMs.length, "catalog"));
    return true;
  }

  async prepare(
    workspaceId: string,
    loader: WorkspaceModelLoader,
    options?: { force?: boolean; purpose?: WorkspaceModelPurpose; preserveReady?: boolean },
  ): Promise<WorkspaceModelReadinessSnapshot> {
    const purpose = options?.purpose ?? "runtime";
    const current = this.snapshots.get(workspaceId);
    // 打开会话模型框后的目录更新会接着重载引擎。已有列表时直接打回 loading
    // 会把选择器清空成「正在加载」。保住当前列表，成功后再替换。
    const preserved = options?.preserveReady === true && current?.status === "ready" ? current : null;
    // catalog 读接受任何 ready 快照（runtime 的结果严格更强，可直接复用）；runtime
    // 读只接受 runtime 快照 —— catalog 只证明本地配置可见，没证明引擎能服务它们。
    if (
      !options?.force &&
      current?.status === "ready" &&
      (purpose === "catalog" || current.purpose === "runtime")
    ) {
      return current;
    }

    // catalog 读不得抢占在飞的 runtime 读：抢占会 cancel 掉那个 controller，把
    // 「引擎已验证」的结论丢掉 —— 发送路径 await 的正是它，结果会静默退化成只
    // 本地可见（无元数据、无 runtimeDefault）。此时直接返回当前快照，由 runtime
    // 读自己收尾。反向（runtime 抢占在飞的 catalog 读）是允许的：更强的结论值得。
    if (
      purpose === "catalog" &&
      this.controllers.has(workspaceId) &&
      current?.purpose === "runtime"
    ) {
      return current;
    }

    this.cancel(workspaceId);
    const controller = new AbortController();
    this.controllers.set(workspaceId, controller);
    if (!preserved) {
      this.update(initialSnapshot(workspaceId, this.retryDelaysMs.length, purpose));
    }

    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
      if (!this.isCurrent(workspaceId, controller)) return this.getSnapshot(workspaceId);
      if (attempt > 0 && !preserved) {
        this.update({
          ...this.getSnapshot(workspaceId),
          status: "retrying",
          attempt,
          nextRetryAt: null,
        });
      }

      let failure: WorkspaceModelReadinessFailure;
      let failureReason: WorkspaceModelReadinessFailureReason;
      let message: string | null = null;
      let retryable = true;
      try {
        const result = await loader({ attempt, signal: controller.signal, purpose });
        if (!this.isCurrent(workspaceId, controller)) return this.getSnapshot(workspaceId);
        if (result.options.length > 0) {
          const ready: WorkspaceModelReadinessSnapshot = {
            workspaceId,
            status: "ready",
            options: result.options,
            runtimeDefault: result.runtimeDefault,
            purpose,
            attempt,
            maxRetries: this.retryDelaysMs.length,
            nextRetryAt: null,
            error: null,
            failureReason: null,
          };
          this.update(ready);
          this.controllers.delete(workspaceId);
          return ready;
        }
        failure = result.emptyKind ?? "empty";
        failureReason = result.failureReason ?? defaultFailureReason(failure);
        message = result.error ?? null;
        retryable = result.retryable ?? true;
      } catch (error) {
        if (!this.isCurrent(workspaceId, controller)) return this.getSnapshot(workspaceId);
        const classified = classifyWorkspaceModelFailure(error);
        failure = classified.status;
        failureReason = classified.failureReason;
        message = errorMessage(error);
      }

      const delayMs = this.retryDelaysMs[attempt];
      if (!retryable || delayMs === undefined) {
        if (preserved) {
          this.controllers.delete(workspaceId);
          return preserved;
        }
        const terminal: WorkspaceModelReadinessSnapshot = {
          workspaceId,
          status: failure,
          options: [],
          runtimeDefault: null,
          purpose,
          attempt,
          maxRetries: this.retryDelaysMs.length,
          nextRetryAt: null,
          error: message,
          failureReason,
        };
        this.update(terminal);
        this.controllers.delete(workspaceId);
        return terminal;
      }

      if (!preserved) {
        this.update({
          workspaceId,
          status: "retrying",
          options: [],
          runtimeDefault: null,
          purpose,
          attempt: attempt + 1,
          maxRetries: this.retryDelaysMs.length,
          nextRetryAt: this.now() + delayMs,
          error: message,
          failureReason,
        });
      }
      await this.wait(delayMs, controller.signal);
    }

    return this.getSnapshot(workspaceId);
  }

  private isCurrent(workspaceId: string, controller: AbortController): boolean {
    return !controller.signal.aborted && this.controllers.get(workspaceId) === controller;
  }

  private update(snapshot: WorkspaceModelReadinessSnapshot): void {
    this.snapshots.set(snapshot.workspaceId, snapshot);
    for (const listener of this.listeners.get(snapshot.workspaceId) ?? []) listener();
  }
}

export type WorkspaceModelReadinessResolveAction =
  | "edit-connection"
  | "open-provider-auth"
  | "open-model-settings"
  | "show-remote-provider-help"
  | "show-remote-empty-help";

export function resolveWorkspaceModelReadinessAction(input: {
  workspaceKind: "local" | "remote";
  endpointKind: "local-openwork" | "remote-openwork" | "remote-opencode" | null;
  status: WorkspaceModelReadinessStatus;
  failureReason: WorkspaceModelReadinessFailureReason | null;
}): WorkspaceModelReadinessResolveAction {
  if (input.workspaceKind === "local") return "open-model-settings";
  if (input.failureReason === "worker-auth") return "edit-connection";
  if (
    input.failureReason === "provider-auth" &&
    input.endpointKind === "remote-openwork"
  ) {
    return "open-provider-auth";
  }
  if (input.status === "empty" || input.failureReason === "workspace-empty") {
    return "show-remote-empty-help";
  }
  return "show-remote-provider-help";
}

/**
 * 本机自建模型的凭据完整性，用于运行时读回的期望集合与缺凭据提示。
 * 官方模型的凭据留在主进程，其展示判据见 configuredModelIsEngineServed。
 */
function configuredModelHasCredentials(model: WorkspaceConfiguredModel): boolean {
  const auth = model.auth;
  if (auth && typeof auth === "object") {
    const type = Reflect.get(auth, "type");
    if (type === "panzhi") {
      return Boolean(Reflect.get(auth, "appId") && Reflect.get(auth, "appKey"));
    }
    if (type === "juzhi") {
      return Boolean(
        Reflect.get(auth, "apiKey") &&
          Reflect.get(auth, "apiSecret") &&
          Reflect.get(auth, "modelId"),
      );
    }
    if (type === "gateway") {
      return Boolean(Reflect.get(auth, "appId") && Reflect.get(auth, "appKey"));
    }
  }
  return Boolean(model.apiKey.trim());
}

/** 本地配置里填齐了地址与模型的条目（与桌面端 `isProjectableModel` 的前三条一致）。 */
function configuredModelHasEndpoint(model: WorkspaceConfiguredModel): boolean {
  return model.enabled && Boolean(model.baseUrl.trim()) && Boolean(model.modelId.trim());
}

/**
 * 「引擎会不会服务这个模型」—— 桌面端 `isProjectableModel`
 * （`apps/desktop/electron/mobilework/engine.mjs`，投影路径的唯一实现）的镜像：
 * panzhi/juzhi/gateway 的凭据在 `auth` 里（`apiKey` 恒为空），只有 bearer 才要求
 * `apiKey` 非空。
 *
 * 为什么展示集必须用它、而不能复用 `configuredModelHasCredentials`：官方/云端目录
 * 条目在到达渲染层之前已被 `redactRemoteModel` 抹空 appId/appKey/apiKey，MoMA 类
 * 条目更是只有登录态 bearer、本就没有静态凭据。用「注册判据」筛展示集会把默认
 * （全云端）安装的冷工作区模型列表筛成空 —— 表现为「未配置模型」并禁用发送。
 *
 * 同步义务：这是边界隔离的刻意副本（`engine.mjs` 是 Electron 主进程的 .mjs，渲染层
 * 不能直接 import），桌面端改 `isProjectableModel` 时这里必须跟着改；对应真值表在
 * `workspace-model-readiness.test.ts` 有钉住。
 */
function configuredModelIsEngineServed(model: WorkspaceConfiguredModel): boolean {
  const authType = model.auth?.type ?? "bearer";
  if (authType === "panzhi" || authType === "juzhi" || authType === "gateway") {
    return true;
  }
  return Boolean(model.apiKey.trim());
}

/**
 * catalog 读的结果：本地配置里「可用」的模型直接成为展示选项。
 *
 * 本地配置没有独立的模型显示名（`modelConfigToEngineProvider` 只把 `modelId`
 * 投影成 models 数组），故 title 取 modelId，与引擎回读的 `model.name || modelID`
 * 在同一投影下取值一致。
 *
 * 空结果不重试（`retryable: false`）：两次尝试之间本地文件不会自己变化，重试只会
 * 让遮罩 / composer 多转完 31s 退避；配置变更由 workspaceModelsInvalidated 事件
 * 驱动 invalidate 后重读。
 */
function catalogWorkspaceModels(
  eligible: WorkspaceConfiguredModel[],
  missingCredentials: boolean,
): WorkspaceModelLoadResult {
  if (eligible.length === 0) {
    return {
      options: [],
      runtimeDefault: null,
      emptyKind: missingCredentials ? "auth-required" : "empty",
      failureReason: missingCredentials ? "provider-auth" : "workspace-empty",
      retryable: false,
    };
  }
  return {
    options: eligible.map((model) => {
      const label = splitConfiguredModelLabel(model.name, model.modelId);
      return {
        providerID: model.id,
        modelID: model.modelId,
        title: label.model,
        providerName: label.series,
      };
    }),
    runtimeDefault: null,
  };
}

/**
 * 本地展示名形如 `<系列> · <模型>`（desktop `store.mjs` 用
 * `name = `${providerName} · ${modelName}`` 组装官方/云端目录条目，例如
 * `MOMA系列 · 九天236B-测试`），而引擎投影（providers.jsonc）已经把两者拆成
 * provider.name / model.name。
 *
 * catalog 读只有这一个合成名，因此必须在这里做同样的拆分：选择器按
 * `providerName` 分组（见 components/model-select-groups.ts），拿合成名当供应商名
 * 会让**每个模型各成一个「xx系列」分组**（2026-09-18 用户现场报告）。
 * 没有 ` · ` 分隔符时退化为「整名当系列、modelId 当模型名」，与历史行为一致。
 */
function splitConfiguredModelLabel(
  name: string | undefined,
  fallbackModelId: string,
): { series: string; model: string } {
  const trimmed = String(name ?? "").trim();
  const separatorIndex = trimmed.indexOf(" · ");
  if (separatorIndex < 0) {
    return { series: trimmed || fallbackModelId, model: fallbackModelId };
  }
  const series = trimmed.slice(0, separatorIndex).trim();
  const model = trimmed.slice(separatorIndex + 3).trim();
  return { series: series || fallbackModelId, model: model || fallbackModelId };
}

/**
 * 远端只查询自己的运行时；本地模型由桌面存储层统一投影，此处只读。
 * `context.purpose` 决定读取深度：`runtime`（默认）核对引擎实际目录；
 * `catalog` 在本地配置处收口，零引擎请求（见 WorkspaceModelPurpose）。
 */
export async function loadWorkspaceModels(
  input: WorkspaceModelPreparationInput,
  context: WorkspaceModelLoadContext,
): Promise<WorkspaceModelLoadResult> {
  if (
    input.workspaceKind === "remote" ||
    !input.hasLocalBridge ||
    !input.workspaceRoot.trim()
  ) {
    return input.readRuntime(context);
  }

  const listConfiguredModels = input.listConfiguredModels;
  if (!listConfiguredModels) {
    return input.readRuntime(context);
  }

  const configured = await listConfiguredModels();
  if (context.signal.aborted) return input.readRuntime(context);
  // 本机配置完整的模型应出现在引擎目录中；不完整的读回不能冒充发送就绪。
  let missingCredentials = false;
  const eligible = configured.filter((model) => {
    if (!configuredModelHasEndpoint(model)) return false;
    if (!configuredModelHasCredentials(model)) {
      missingCredentials = true;
      return false;
    }
    return true;
  });

  // catalog 读：本地配置就是展示所需的全部事实，到此为止 —— 不注册、不 reload、
  // 不读引擎。冷工作区的展示不需要初始化实例；发送仍须独立核对运行时。
  //
  // 展示集按「引擎会不会服务它」筛（configuredModelIsEngineServed），不按「我们要不要
  // 自己注册它」筛：后者对 gateway 型要求 appId/appKey，而官方/云端目录条目的凭据只
  // 存在于主进程（`models:list` 返回前被 redactRemoteModel 抹空），MoMA 类条目更是只有
  // 登录态 bearer。用注册判据筛展示集会把默认（全云端）安装的模型列表筛成空。
  if (context.purpose === "catalog") {
    let displayMissingCredentials = false;
    const displayable = configured.filter((model) => {
      if (!configuredModelHasEndpoint(model)) return false;
      if (configuredModelIsEngineServed(model)) return true;
      displayMissingCredentials = true;
      return false;
    });
    const local = catalogWorkspaceModels(displayable, displayMissingCredentials);
    const native = await input.listNativeCatalog?.() ?? [];
    if (context.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const options = [...local.options];
    for (const option of native) {
      if (!options.some((existing) => existing.providerID === option.providerID && existing.modelID === option.modelID)) {
        options.push(option);
      }
    }
    return options.length ? { options, runtimeDefault: null } : local;
  }

  const runtime = await input.readRuntime(context);
  const expectedModelsVisible = eligible.every((model) =>
    runtime.options.some(
      (option) =>
        option.providerID === model.id && option.modelID === model.modelId,
    ),
  );
  if (eligible.length > 0 && !expectedModelsVisible) {
    const missing = eligible
      .filter(
        (model) =>
          !runtime.options.some(
            (option) =>
              option.providerID === model.id && option.modelID === model.modelId,
          ),
      )
      .map((model) => `${model.id}/${model.modelId}`)
      .join(", ");
    return {
      options: [],
      runtimeDefault: null,
      emptyKind: "unreachable",
      failureReason: "runtime-incomplete",
      retryable: true,
      error: `Configured model providers are not ready: ${missing}`,
    };
  }
  if (runtime.options.length === 0 && missingCredentials) {
    return {
      ...runtime,
      emptyKind: "auth-required",
      failureReason: "provider-auth",
      retryable: false,
    };
  }
  return runtime;
}
