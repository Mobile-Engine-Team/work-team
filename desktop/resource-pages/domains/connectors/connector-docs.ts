/**
 * 外部产品使用文档链接。本地维护，不随资产接口下发。
 * key = assetId；市场资产 connector.id 当前等于 assetId
 * （synthesizeConnectorPreset 用 presetSourceId ?? assetId，
 *  若云端未来下发 presetSourceId 需复核此映射）。
 */
export const CONNECTOR_DOC_LINKS: Record<string, string> = {
  CONNECTOR_0000001: "https://www.kdocs.cn/l/cj0OmYvBTaKd", // 百度地图
  CONNECTOR_0000002: "https://www.kdocs.cn/l/ckyybUY4d4Zr", // 天眼查
  CONNECTOR_0000003: "https://www.kdocs.cn/l/cvhhK1joYtOM", // 通达信
  CONNECTOR_0000004: "https://www.kdocs.cn/l/cuiYKaNxh8fx", // 腾讯文档
  CONNECTOR_0000005: "https://www.kdocs.cn/l/cbQz6L4S8Lq6", // 博众财报
  CONNECTOR_0000006: "https://www.kdocs.cn/l/ctOITPkTv3qQ", // AI 百度搜索器
};

export const connectorDocUrl = (connectorId: string): string | undefined =>
  CONNECTOR_DOC_LINKS[connectorId];
