/**
 * 托管引擎 inline 配置的分层合成（纯函数，无 I/O）。
 *
 * 受管 OpenCode 子进程的 `MOBILE_CODER_CONFIG_CONTENT` 只有一个写者：本模块按显式分层
 * 合成，优先级从低到高固定为：
 *
 *   1. `hostInherited` —— 宿主经 `MOBILE_CODER_CONFIG_CONTENT` 传入的外部配置，调用方
 *      必须先 sanitize（记录类工具 deny、托管技能快照过滤）。
 *   2. `productRuntime` —— `buildOpenworkRuntimeConfigObject()` 产出的产品运行时配置
 *      （agent.build / agent.plan、default_agent、permission、compaction、内置 plugin、MCP
 *      投影；旧 `mobilework` 仅作历史会话兼容别名保留）。
 *   3. `runtimeOverlays` —— 启动期覆盖层：`config` 合并到最高优先级；`omit` 在合成后
 *      删除顶层键（例如动态 providers 文件已是 configPath 时，inline 里不能再带
 *      provider 启动快照）。
 *
 * 不变量：`productRuntime` 的键必然出现在结果中，除非被 `runtimeOverlays.omit` 显式
 * 删除。任何继承输入都不得让产品运行时配置整块消失——这正是本模块存在的理由。
 *
 * 合并规则：
 * - 普通对象递归合并（高层逐键覆盖；同键对象继续下钻，如 permission、agent、mcp）；
 * - 数组按低层→高层拼接并对 JSON 标量去重（plugin / instructions 等两边都要保留）；
 *   数组排序语义（如内置插件顺序）由调用方在合成后再归一化，不在这里猜；
 * - 其余值（含 null）高层覆盖。
 */

export type ManagedEngineConfigObject = Record<string, unknown>;

export type ManagedEngineRuntimeOverlays = {
  /** 最高优先级的覆盖配置。 */
  config?: ManagedEngineConfigObject;
  /** 合成后从结果中删除的顶层键。 */
  omit?: readonly string[];
};

export type ManagedEngineConfigLayers = {
  /** 外部宿主继承配置，调用方已 sanitize；缺省表示没有继承输入。 */
  hostInherited?: ManagedEngineConfigObject;
  /** 产品运行时配置，必填。 */
  productRuntime: ManagedEngineConfigObject;
  /** 启动期覆盖层。 */
  runtimeOverlays?: ManagedEngineRuntimeOverlays;
};

function isPlainObject(value: unknown): value is ManagedEngineConfigObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonScalar(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** `__proto__` 来自外部 JSON 时必须作为普通自有属性写入，不能落进原型链。 */
function setOwn(target: ManagedEngineConfigObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

function mergeArrays(low: readonly unknown[], high: readonly unknown[]): unknown[] {
  const merged = [...low];
  for (const item of high) {
    if (isJsonScalar(item) && merged.some((existing) => isJsonScalar(existing) && existing === item)) continue;
    merged.push(item);
  }
  return merged;
}

function mergeValues(low: unknown, high: unknown): unknown {
  if (Array.isArray(low) && Array.isArray(high)) return mergeArrays(low, high);
  if (isPlainObject(low) && isPlainObject(high)) return mergeObjects(low, high);
  return high;
}

function mergeObjects(low: ManagedEngineConfigObject, high: ManagedEngineConfigObject): ManagedEngineConfigObject {
  const merged: ManagedEngineConfigObject = { ...low };
  for (const [key, value] of Object.entries(high)) {
    if (value === undefined) continue;
    setOwn(merged, key, Object.hasOwn(low, key) ? mergeValues(low[key], value) : value);
  }
  return merged;
}

/** 按 hostInherited < productRuntime < runtimeOverlays 合成最终 inline 配置对象。 */
export function composeManagedEngineInlineConfig(layers: ManagedEngineConfigLayers): ManagedEngineConfigObject {
  const merged = mergeObjects(
    mergeObjects(layers.hostInherited ?? {}, layers.productRuntime),
    layers.runtimeOverlays?.config ?? {},
  );
  for (const key of layers.runtimeOverlays?.omit ?? []) delete merged[key];
  return merged;
}
