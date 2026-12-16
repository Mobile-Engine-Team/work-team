/**
 * MobileWork `local_time` tool — 解决「模型不知道当前时间」的用户反馈。
 *
 * 插件运行在引擎进程内，`new Date()` 直接反映操作系统的本地时间与本地时区；
 * 工具在每次调用时取实时值，避免把静态时间写进系统提示后随长会话逐渐变陈旧。
 * 模型只需要日期/时间/相对时间换算（今天、明天、本周）或时效性判断时调用它，
 * 不再依赖训练数据里的过期「当前日期」。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与其命名别名
 * 同引用，加载器按引用去重）；helper 一律放 local-time-core.ts。契约由
 * plugin-entry-exports.test.ts 守护。
 */

import { localTimeSnapshot } from "./local-time-core.js";

export const OpenWorkLocalTime = async () => ({
  tool: {
    local_time: {
      description:
        "获取本机当前时间：本地日期时间、星期、时区、UTC 偏移和 Unix 时间戳。" +
        "当需要知道现在的日期/时间、换算「今天/明天/本周几号」等相对时间，或判断内容时效性时调用。",
      args: {},
      async execute() {
        return JSON.stringify(localTimeSnapshot(), null, 2);
      },
    },
  },
});

export default OpenWorkLocalTime;
