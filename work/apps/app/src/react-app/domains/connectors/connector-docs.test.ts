import { describe, expect, test } from "bun:test";

import { CONNECTOR_DOC_LINKS, connectorDocUrl } from "./connector-docs";

describe("connectorDocUrl", () => {
  test("6 个有文档连接器的 assetId 均命中映射", () => {
    expect(Object.keys(CONNECTOR_DOC_LINKS)).toHaveLength(6);
    for (const assetId of [
      "CONNECTOR_0000001",
      "CONNECTOR_0000002",
      "CONNECTOR_0000003",
      "CONNECTOR_0000004",
      "CONNECTOR_0000005",
      "CONNECTOR_0000006",
    ]) {
      expect(connectorDocUrl(assetId)).toMatch(/^https:\/\/www\.kdocs\.cn\/l\//);
    }
  });

  test("未登记的连接器返回 undefined（不渲染按钮）", () => {
    expect(connectorDocUrl("CONNECTOR_0000008")).toBeUndefined();
    expect(connectorDocUrl("http-webhook")).toBeUndefined();
    expect(connectorDocUrl("")).toBeUndefined();
  });
});
