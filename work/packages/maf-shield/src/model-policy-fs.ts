// 从磁盘读 models.json 得出 MAF 开关策略（opencode 插件侧）。
//
// 实现在同目录的 model-policy-fs.mjs：同一个读取器要同时被引擎插件（TS）与桌面
// 主进程（Electron 普通 `.mjs`，无法 import `.ts`）使用。本文件只做类型化再导出，
// 保留既有 import 路径与类型形状（类型见 model-policy-fs.d.mts）。
//
// 本模块用 node:fs，**不从 index.ts 导出**——渲染层也 import 这个包，导出会把
// node:fs 拖进浏览器 bundle。

export { createMafPolicyReader } from "./model-policy-fs.mjs";
