/**
 * 官方（内部）模型 provider 判定——上报 modelSource 与积分结算/展示共用的唯一谓词。
 * 语义详见 model-source.mjs 头注释。
 */

/** 官方目录未接线（非桌面宿主 / 派生失败）时的兜底判定集合。 */
export declare const FALLBACK_INNER_PROVIDER_IDS: string[];

/** 把逗号分隔的 env 值解析成 id 列表：逐项 trim、丢弃空项；非法/缺失返回 `[]`。 */
export declare function parseProviderIdList(value: unknown): string[];

/**
 * 按优先级解析判定集合：env 非空 > 目录派生非空 > 兜底；返回值保证非空
 * （目录派生显式空集除外）。
 */
export declare function resolveInnerProviderIds(inputs?: {
  envIds?: readonly string[] | ReadonlySet<string>;
  catalogIds?: readonly string[] | ReadonlySet<string>;
  fallbackIds?: readonly string[] | ReadonlySet<string>;
}): string[];

/** inner 判定：条目支持 `前缀*` 通配，其余精确匹配；判定对象为空返回 false。 */
export declare function matchInnerProviderId(
  providerId: unknown,
  innerIds: readonly string[] | ReadonlySet<string>,
): boolean;
