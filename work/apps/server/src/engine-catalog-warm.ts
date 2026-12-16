/**
 * 受管引擎的**目录级 catalog 后台预热**（片 26）。
 *
 * 动机（2026-09-18 真机实测）：本移植把「打开页面就顺手读引擎」的路径全部收口之后（片 16/21），
 * 引擎的**一次性冷启动代价**被推迟到了用户第一次发送的时刻：
 *
 * - 一次进程内首次 `/agent` 要现算整份 agent catalog（用户机器上 961KB，含全部 skill 的
 *   `external_directory` 允许项）——冷时实测 14.7–18.9s，热后 13ms；
 * - 首次 `/provider` 要装载 7249 个模型的 catalog ——冷时实测数秒到 ~22s，热后 0.23s；
 * - 首个实例创建本身还要加载全部 opencode 插件（本仓库随包 18 个）——冷 OS 页缓存下同样要数秒。
 *
 * 这些代价都是**每引擎进程一次**（模块缓存 / 全局 catalog），与「哪个工作区」无关。因此在引擎
 * 就绪后、用户还没发消息之前，用一次只读请求把它们提前付掉，而**不实例化任何用户工作区**
 * （片 16/21 的「打开页面不唤醒冷工作区」契约不变）——这就是 `directory` 必须是**我们自己拥有的
 * 一次性 scratch 目录**的原因：
 *
 * - 不能用用户工作区：那正是片 16/21 收口掉的行为，而且实例创建会让 opencode 在该目录
 *   bootstrap 一个项目（实测会改写该目录 `.mobile-coder/` 下的文件）；
 * - 也不能省略 `directory` 走「引擎默认目录」：受管引擎的 cwd 就是 `MOBILEWORK_MANAGED_OPENCODE_CWD`
 *   或**第一个工作区的路径**（见 embedded.ts），省略等于拿用户工作区做预热。
 *
 * 调用方负责创建并长期复用这个 scratch 目录（见 embedded.ts 的 `engineWarmDirectory`）。
 *
 * 只读、后台、best-effort：失败只记日志（下次进程启动再试），绝不阻塞启动、绝不影响任何请求路径。
 * 只对**受管本地引擎**装配（见 embedded.ts）：外部/远端引擎不归我们管，不替它做预热。
 */

/** 预热的读取顺序：先 provider（最贵、且模型解析依赖它），再 agent。 */
const WARM_READ_PATHS = ["/provider", "/agent"] as const;

/** 单步预算：与实例初始化预算同级（冷引擎首次装载模型 catalog 可能十几秒）。 */
export const ENGINE_CATALOG_WARM_STEP_BUDGET_MS = 180_000;

export type EngineCatalogWarmStep = {
  path: string;
  ok: boolean;
  status?: number;
  durationMs: number;
  error?: string;
};

export type EngineCatalogWarmResult = {
  ok: boolean;
  durationMs: number;
  steps: EngineCatalogWarmStep[];
};

/**
 * 预热受管引擎的目录级 catalog。**不抛错**：任何失败都只体现在返回值与日志里。
 *
 * `directory` 必须是调用方拥有的 scratch 目录（不是用户工作区，也不是引擎默认 cwd）。
 */
export async function warmManagedEngineCatalog(input: {
  baseUrl: string;
  /** 预热用的 scratch 目录（调用方创建）。绝不传用户工作区。 */
  directory: string;
  authHeader?: string | null;
  log?: (level: "info" | "warn", message: string, attributes?: Record<string, unknown>) => void;
  budgetMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<EngineCatalogWarmResult> {
  const log = input.log ?? (() => {});
  const fetchImpl = input.fetchImpl ?? fetch;
  const budgetMs = input.budgetMs ?? ENGINE_CATALOG_WARM_STEP_BUDGET_MS;
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.authHeader) headers.Authorization = input.authHeader;

  const started = Date.now();
  const steps: EngineCatalogWarmStep[] = [];
  log("info", "engine catalog warm start", {
    baseUrl: input.baseUrl,
    directory: input.directory,
    paths: [...WARM_READ_PATHS],
  });

  for (const path of WARM_READ_PATHS) {
    const stepStarted = Date.now();
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(budgetMs);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      const url = new URL(path, input.baseUrl);
      url.searchParams.set("directory", input.directory);
      const response = await fetchImpl(url.toString(), {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      // 必须读完响应体：这批响应不小（/provider ~5.9MB），不读会让连接一直挂着。
      await response.arrayBuffer().catch(() => undefined);
      const step: EngineCatalogWarmStep = {
        path,
        ok: response.ok,
        status: response.status,
        durationMs: Date.now() - stepStarted,
      };
      steps.push(step);
      if (!step.ok) log("warn", "engine catalog warm step failed", { ...step });
    } catch (error) {
      const step: EngineCatalogWarmStep = {
        path,
        ok: false,
        durationMs: Date.now() - stepStarted,
        error: error instanceof Error ? error.message : String(error),
      };
      steps.push(step);
      log("warn", "engine catalog warm step failed", { ...step });
    } finally {
      signal.removeEventListener("abort", abort);
      controller.abort();
    }
  }

  const result: EngineCatalogWarmResult = {
    ok: steps.every((step) => step.ok),
    durationMs: Date.now() - started,
    steps,
  };
  log(result.ok ? "info" : "warn", "engine catalog warm done", {
    ok: result.ok,
    durationMs: result.durationMs,
    steps: result.steps.map((step) => `${step.path}:${step.ok ? "ok" : "failed"}:${step.durationMs}ms`),
  });
  return result;
}
