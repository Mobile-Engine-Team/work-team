// 按模型的 MAF 开关策略（纯逻辑，无运行环境依赖）。
//
// 实现在同目录的 model-policy.mjs：判定要同时被引擎插件（TS）、桌面主进程
// （Electron 普通 `.mjs`，无法 import `.ts`）与渲染层使用，只能有一份。本文件只做
// 类型化再导出，保留既有 import 路径与类型形状（类型见 model-policy.d.mts）。
//
// 数据源是 models.json（「我的模型」的唯一 source of truth）：顶层 `officialMaf`
// 管官方（内置）模型，`models[].mafEnabled` 管用户自建模型。插件从磁盘读它
// （model-policy-fs.ts），渲染层从 store 经 IPC 读同一份状态。
//
// provider id 与 model.id 一一对应（见 model-projection.mjs：投影时 provider 的键
// 就是 model.id），所以网关里拿到的 providerID 可以直接在这里查。

export {
  DEFAULT_MAF_ENABLED,
  defaultMafModelPolicy,
  resolveMafEnabled,
  isMafEnabledForProvider,
  isMafEnabledForUnknownProvider,
  parseMafModelPolicy,
  type MafModelPolicy,
} from "./model-policy.mjs";
