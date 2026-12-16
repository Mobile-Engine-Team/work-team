/**
 * 「修改当前对话正在使用的专家」的工具 —— opencode 插件入口（薄壳）。
 *
 * 设计取舍与安全边界见实现核心 mobilework-expert-manager-core.ts 的头注。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与其命名别名
 * 同引用，加载器按引用去重）；schema / 工厂 / helper 一律放
 * mobilework-expert-manager-core.ts。契约由 plugin-entry-exports.test.ts 守护。
 */

import { createMobileWorkExpertManagerPlugin } from "./mobilework-expert-manager-core.js";

export const MobileWorkExpertManager = createMobileWorkExpertManagerPlugin();

export default MobileWorkExpertManager;
