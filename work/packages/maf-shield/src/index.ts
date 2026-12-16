// @openwork/maf-shield —— MAF 旁路检测的 TS 接入层。
//
// 供渲染层输出门控与 opencode 插件共用：类型 + 客户端 + 判定归一化与脱敏。
// 线上 wire 是云端 `MAF_URL` 下发的完整旁路检测地址（当前为网关的 `/maf/chat/completions`；
// 单轮整段文本、Bearer 登录 token），
// 唯一实现在 `./bypass.mjs`（子路径 `@openwork/maf-shield/bypass`，桌面主进程 .mjs 直接消费）；
// 本包不持有凭证、不绑定运行环境，也不再提供旧 `/v2/moderate` 直连传输。

export * from "./types";
export * from "./transport";
export * from "./verdict";
export * from "./extensions";
export * from "./stream-moderator";
export * from "./client";
export * from "./model-policy";
export * from "./internal-session";
export * from "./user-input-text";
// 注意：./model-policy-fs 用 node:fs，故意不在此导出——渲染层也 import 本包。
