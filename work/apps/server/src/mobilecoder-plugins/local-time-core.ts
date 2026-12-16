/**
 * `local_time` 的纯函数核心：时间快照的采集与渲染。
 *
 * 独立于插件入口（mobilework-local-time.ts）存在的原因：opencode v1.16.2 的 legacy
 * 插件加载器把入口模块命名空间里的**每个 export 都当插件入口**调用，入口文件只能
 * 导出插件函数本身；这些 helper 若留在入口里会被拿 `PluginInput` 误调。
 * 守护测试：plugin-entry-exports.test.ts。
 */

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 渲染本地 `YYYY-MM-DD HH:mm:ss`（不带毫秒，使用本地时区的年月日时分秒）。 */
export function formatLocalDateTime(now: Date): string {
  return (
    `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ` +
    `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
  );
}

/** UTC 偏移（分钟，东为正，即 `-now.getTimezoneOffset()`）渲染为 `±HH:mm`。 */
export function formatUtcOffset(offsetMinutesEast: number): string {
  const sign = offsetMinutesEast < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutesEast);
  return `${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
}

export type LocalTimeSnapshot = {
  local: string;
  weekday: string;
  timezone: string;
  utcOffset: string;
  iso: string;
  unix: number;
  unixMs: number;
};

/** 汇总一次本地时间快照；`now` 可注入以便测试。 */
export function localTimeSnapshot(now = new Date()): LocalTimeSnapshot {
  return {
    local: formatLocalDateTime(now),
    weekday: `星期${WEEKDAYS[now.getDay()]}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown",
    utcOffset: formatUtcOffset(-now.getTimezoneOffset()),
    iso: now.toISOString(),
    unix: Math.floor(now.getTime() / 1000),
    unixMs: now.getTime(),
  };
}
