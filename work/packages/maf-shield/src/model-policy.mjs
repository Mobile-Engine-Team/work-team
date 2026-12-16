// 按模型的 MAF 开关判定（纯逻辑，无运行环境依赖）。
//
// 数据源是 models.json（「我的模型」的唯一 source of truth）：顶层 `officialMaf`
// 管官方（内置）模型，`models[].mafEnabled` 管用户自建模型。
//
// 这一份实现刻意做成原生 ESM：判定要同时被三类消费者使用——引擎插件（TS，读
// host-process 内的 models.json）、桌面主进程（Electron `.mjs`，送检前在拉云端配置
// 之前用它拦一道）、渲染层（经 IPC 读同一份落盘状态）。主进程是普通 `.mjs`，无法
// import `.ts`，若各自再写一份解析，开关语义必然漂移。
//
// 类型声明见 model-policy.d.mts；TS 侧的 `model-policy.ts` 只是它的类型化再导出。

/** 官方与自定义模型共用的本机默认值。 */
export const DEFAULT_MAF_ENABLED = false;

/** 仅采纳显式布尔开关；旧配置缺失字段或非法值使用统一默认值。 */
export function resolveMafEnabled(value) {
  return typeof value === "boolean" ? value : DEFAULT_MAF_ENABLED;
}

/** 文件缺失或无法读取时使用默认策略。 */
export function defaultMafModelPolicy() {
  return { officialMaf: DEFAULT_MAF_ENABLED, byId: new Map() };
}

/** 解析 models.json 的内容，保留显式选择，未配置的开关默认关闭。 */
export function parseMafModelPolicy(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultMafModelPolicy();
  const { officialMaf, models } = raw;
  const byId = new Map();
  if (Array.isArray(models)) {
    for (const entry of models) {
      if (!entry || typeof entry !== "object") continue;
      const { id, mafEnabled } = entry;
      if (typeof id !== "string" || id.length === 0) continue;
      byId.set(id, resolveMafEnabled(mafEnabled));
    }
  }
  return { officialMaf: resolveMafEnabled(officialMaf), byId };
}

/** 某个 provider 的流量是否要过 MAF。未登记的 id（内置模型、或第三方 provider）
 *  一律跟随官方总开关。 */
export function isMafEnabledForProvider(policy, providerId) {
  const own = policy.byId.get(providerId);
  return own === undefined ? policy.officialMaf : own;
}

/**
 * 送检请求携带的模型身份缺失时的判定口径。
 *
 * provider 未知（远控 prompt 不带 model、插件实例重建后的补审、宿主经提示词润色
 * 通道直达 `moderate()`）时按**官方总开关**处理：用户关掉总开关就是明确的
 * 「本机不要再送检」，此时不能再按逐模型开关去猜，也不能 fail-closed 硬送。
 */
export function isMafEnabledForUnknownProvider(policy) {
  return policy.officialMaf;
}
