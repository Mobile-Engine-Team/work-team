/**
 * MobileWork OTEL 遥测插件 —— opencode 插件入口（薄壳）。
 *
 * 设计取舍（为什么惰性初始化、为什么构建期内联上游插件、配置 env 通道、已知边界）
 * 见实现核心 otel-core.ts 的头注。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与其命名别名
 * 同引用，加载器按引用去重）；工厂与 helper 一律放 otel-core.ts，不得在此
 * re-export。契约由 plugin-entry-exports.test.ts 守护。
 */

import { createOpenworkOtelPlugin } from "./otel-core.js";

export const OpenworkOtel = createOpenworkOtelPlugin();

export default OpenworkOtel;
