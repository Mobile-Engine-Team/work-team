/**
 * /provider 切片契约（设计：docs/designs/workspace-runtime-availability.md §6.2 P-1）。
 *
 * 引擎 GET /provider 返回内置全量模型 catalog（实测 5.49MB：207 provider / 7249
 * 模型，实际 connected 仅 9），且引擎无过滤参数。调用方（模型就绪等热路径）以
 * `x-mw-provider-slice: connected` 显式 opt-in，服务端代理在透传前裁剪：非
 * connected 的 provider 剔除 `models`（保留 provider 壳），`connected`/`default`
 * 原样。本模块是切片规则的单一实现，server（主实现点）与渲染层共享同一契约，
 * 不各自理解「哪些 provider 重要」。
 */

export const PROVIDER_SLICE_HEADER = "x-mw-provider-slice";

export const PROVIDER_SLICE_CONNECTED = "connected";

/**
 * 裁剪 /provider 响应载荷。非 provider-list 形状（缺 all/connected 数组）返回
 * null，调用方按原样透传——契约层不做业务猜测。
 *
 * 只保留 `connected` 集合内 provider 的 models。不能用 `source === "custom"`
 * 作保留条件：受管引擎把全量 models.dev catalog 也标为 custom（实测 213
 * custom / 9 config，几乎全部是 catalog 条目），source 不是可靠判据。
 * connected 是引擎自己的权威清单；切片数据仅供模型就绪热路径，其消费方
 * （getConnectedProviderItems）本就只取 connected。
 */
export function sliceProviderListForConnected(payload) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !Array.isArray(payload.all) ||
    !Array.isArray(payload.connected)
  ) {
    return null;
  }
  const connected = new Set(payload.connected.map((id) => String(id)));
  return {
    ...payload,
    all: payload.all.map((provider) => {
      if (!provider || typeof provider !== "object") return provider;
      const id = typeof provider.id === "string" ? provider.id : null;
      if (id !== null && connected.has(id)) return provider;
      if (provider.models === undefined || provider.models === null) return provider;
      const { models, ...rest } = provider;
      void models;
      return rest;
    }),
  };
}
