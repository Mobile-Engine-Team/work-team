import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { AssetRecord } from "../shared/assets-api";
import { connectorPackageToPreset, mapConnectorRecord } from "./use-connector-assets";

const packageEntry = { assetId: "CONNECTOR_0000011", assetName: "有道云笔记", description: "" };

describe("connectorPackageToPreset", () => {
  test("包体 server + secrets → preset，timeout 保持毫秒", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      secrets: [{ key: "token", label: "有道云笔记 API Key", default: "" }],
      server: {
        type: "remote",
        url: "https://open.mail.163.com/api/ynote/mcp/sse",
        transport: "sse",
        headers: { "x-api-key": "{{token}}" },
        timeout: 120000,
      },
    });
    expect(preset.id).toBe("CONNECTOR_0000011");
    expect(preset.authType).toBe("apikey");
    // 标签沿用产品统一的「密钥」规则，不采用包体 label。
    expect(preset.secrets).toEqual([{ key: "token", label: "密钥" }]);
    expect(preset.mcp).toEqual({
      type: "remote",
      url: "https://open.mail.163.com/api/ynote/mcp/sse",
      transport: "sse",
      headers: { "x-api-key": "{{token}}" },
      timeout: 120000,
    });
  });

  test("未声明 transport 时按 url 的 /sse 后缀判定", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      secrets: [{ key: "apikey" }],
      server: { url: "https://mcp-server.get88.cn/finance/sse", headers: { apikey: "{{apikey}}" } },
    });
    expect(preset.mcp?.transport).toBe("sse");
  });

  test("非 /sse 端点不写 transport，交给引擎默认", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      server: { url: "http://lingjikbv2.datacenter.xin:20018/mcp" },
    });
    expect(preset.mcp?.transport).toBeUndefined();
    expect(preset.secrets).toBeUndefined();
    expect(preset.authType).toBe("none");
  });

  test("secrets 为空数组表示无需密钥", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      secrets: [],
      server: { url: "http://lingjikbv2.datacenter.xin:20018/mcp" },
    });
    expect(preset.secrets).toBeUndefined();
    expect(preset.authType).toBe("none");
  });

  test("未声明 secrets 时回落到占位符推断", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      server: { url: "https://x.example/mcp?ak={{ak}}", headers: { "X-Key": "{{ak}}" } },
    });
    expect(preset.secrets?.map((s) => s.key)).toEqual(["ak"]);
  });

  test("包体 default 透传，重复 key 去重、空 key 忽略", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      secrets: [{ key: "token", default: "preseeded" }, { key: "token" }, { key: "  " }],
      server: { url: "https://x.example/mcp", headers: { Authorization: "{{token}}" } },
    });
    expect(preset.secrets).toEqual([{ key: "token", label: "密钥", default: "preseeded" }]);
  });

  test("多个密钥类声明保留原 key 作为标签", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      secrets: [{ key: "ak" }, { key: "token" }],
      server: { url: "https://x.example/mcp?ak={{ak}}&token={{token}}" },
    });
    expect(preset.secrets).toEqual([
      { key: "ak", label: "ak" },
      { key: "token", label: "token" },
    ]);
  });

  test("local stdio：command + args + environment", () => {
    const preset = connectorPackageToPreset(packageEntry, {
      server: {
        type: "local",
        command: "npx",
        args: ["-y", "some-mcp"],
        environment: { API_KEY: "{{api_key}}" },
      },
    });
    expect(preset.mcp).toEqual({
      type: "local",
      command: ["npx", "-y", "some-mcp"],
      environment: { API_KEY: "{{api_key}}" },
    });
    expect(preset.secrets?.map((s) => s.key)).toEqual(["api_key"]);
  });

  test("包体没有 server 时抛错", () => {
    expect(() => connectorPackageToPreset(packageEntry, {})).toThrow("该工具未提供 MCP 服务定义");
  });
});

const record = (overrides: Partial<AssetRecord> = {}): AssetRecord => ({
  assetId: "CONNECTOR_0000002",
  assetName: "天眼查",
  assetType: "connector",
  category: "连接器",
  ...overrides,
});

describe("mapConnectorRecord", () => {
  test("maps publisher, construction type, and counts for market cards", () => {
    const mapped = mapConnectorRecord(record({
      createUserName: " 张三 ",
      orgName: " 广州公司 ",
      constructionType: "provincial",
      businessTypeName: "财务",
      usageCount: 12,
      downloadCount: 56,
      isFeatured: true,
      didContent: "did:cmt:example",
      sourceChannel: "zhongtai_skill_hub",
    }));
    expect(mapped.createUserName).toBe("张三");
    expect(mapped.orgName).toBe("广州公司");
    expect(mapped.constructionType).toBe("provincial");
    expect(mapped.businessTypeName).toBe("财务");
    expect(mapped.usageCount).toBe(12);
    expect(mapped.downloadCount).toBe(56);
    expect(mapped.isFeatured).toBe(true);
    expect(mapped.didContent).toBe("did:cmt:example");
    expect(mapped.sourceChannel).toBe("zhongtai_skill_hub");
  });

  test("omits blank market fields", () => {
    const mapped = mapConnectorRecord(record({
      createUserName: "  ",
      orgName: "/",
      constructionType: "other",
    }));
    expect(mapped.createUserName).toBeUndefined();
    expect(mapped.orgName).toBeUndefined();
    expect(mapped.constructionType).toBeUndefined();
    expect(mapped.usageCount).toBeUndefined();
    expect(mapped.downloadCount).toBeUndefined();
    expect(mapped.isFeatured).toBe(false);
    expect(mapped.sourceChannel).toBeUndefined();
  });
});

describe("tool market card copy", () => {
  test("does not render businessTypeName on the connector card footer", () => {
    const source = readFileSync(new URL("../experts/tabs-connectors.tsx", import.meta.url), "utf8");
    expect(source).not.toMatch(/entry\.businessTypeName/);
    expect(source).toContain("MarketAssetStatsFooter");
    expect(source).toContain("sourceChannel={entry.sourceChannel}");
  });

  test("hides org and construction type on tool cards", () => {
    // 2026-11-04：机构行与建设主体 chip 按产品要求隐藏，与技能卡（2026-10-28，849df9ce2）一致。
    const source = readFileSync(new URL("../experts/tabs-connectors.tsx", import.meta.url), "utf8");
    const card = source.slice(source.indexOf("function McpConnectorCard"));
    expect(card).toContain("isFeatured: entry.isFeatured");
    expect(card).toContain("didContent: entry.didContent");
    expect(card).not.toContain("orgName: entry.orgName");
    expect(card).not.toContain("orgName: isUserCreatedConnectorId");
    expect(card).not.toContain("constructionType: entry.constructionType");
  });

  test("tool detail modal hides the publisher contact line", () => {
    // 2026-11-04：弹窗的创建人/机构全路径与卡片一起隐藏，与技能详情（849df9ce2）口径一致。
    const source = readFileSync(new URL("../experts/tabs-connectors.tsx", import.meta.url), "utf8");
    const modal = source.slice(
      source.indexOf("function ConnectorDetailModal"),
      source.indexOf("function ConnectorsEmptyState"),
    );
    expect(modal).not.toContain("<AssetContactLine");
    expect(modal).not.toContain("createUserName=");
    expect(modal).toContain("entry.assetName");
    expect(modal).toContain("取消");
  });

  test("paints the tool market on the white workspace pane", () => {
    // 05bb99803 起白底由专家工作区页面提供（bg-[var(--mw-home-pane)]），市场内容不再自套白卡；
    // 断言保留「不退回灰底套白卡」的约束。
    const page = readFileSync(new URL("../experts/expert-workspace-page.tsx", import.meta.url), "utf8");
    expect(page).toContain("bg-[var(--mw-home-pane)]");
    const source = readFileSync(new URL("../experts/tabs-connectors.tsx", import.meta.url), "utf8");
    const catalog = source.slice(
      source.indexOf("与技能列表一致：右侧内容区铺满白底"),
      source.indexOf("function ConnectorDetailModal"),
    );
    expect(catalog).not.toContain("bg-[var(--mw-workspace-bg)]");
    expect(catalog).not.toContain("rounded-[10px]");
    expect(catalog).toContain("WORKSPACE_SUBHEAD_OFFSET_CLASS");
    expect(catalog).toContain("CardSectionDivider");
  });

  test("tool market cards share the skill-card frame", () => {
    const source = readFileSync(new URL("../experts/tabs-connectors.tsx", import.meta.url), "utf8");
    expect(source).toContain("function McpConnectorCard");
    expect(source).toContain("MARKET_ASSET_CARD_FRAME_CLASS");
  });
});
