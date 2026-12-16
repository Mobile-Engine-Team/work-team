/**
 * MobileWork CMCC 数据上报插件入口（事件采集 → 组装 → 本地落盘）。逻辑主体在
 * mobilework-reporting-core.ts；本文件只导出插件函数本身（default 与命名别名
 * 同引用，加载器按引用去重），helper 不准从这里出——契约由
 * plugin-entry-exports.test.ts 守护。
 */

import { createMobileworkReportingPlugin } from "./mobilework-reporting-core.js";

export const MobileworkReporting = createMobileworkReportingPlugin();

export default MobileworkReporting;
