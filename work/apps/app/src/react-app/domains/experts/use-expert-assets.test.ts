import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { AssetRecord } from "../shared/assets-api";
import { mapExpertRecord, mapTeamRecord } from "./use-expert-assets";

const expertRecord = (overrides: Partial<AssetRecord> = {}): AssetRecord => ({
  assetId: "EXPERT_0001",
  assetName: "财务专家",
  assetType: "expert",
  category: "财务",
  ...overrides,
});

const teamRecord = (overrides: Partial<AssetRecord> = {}): AssetRecord => ({
  assetId: "GROUP_0001",
  assetName: "投研专家团",
  assetType: "group",
  category: "研究分析",
  ...overrides,
});

describe("mapExpertRecord", () => {
  test("maps publisher, construction type, business type, and counts", () => {
    const mapped = mapExpertRecord(expertRecord({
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
    const mapped = mapExpertRecord(expertRecord({
      createUserName: "  ",
      orgName: "/",
      constructionType: "other",
    }));
    expect(mapped.createUserName).toBeUndefined();
    expect(mapped.orgName).toBeUndefined();
    expect(mapped.constructionType).toBeUndefined();
    expect(mapped.businessTypeName).toBeUndefined();
    expect(mapped.usageCount).toBeUndefined();
    expect(mapped.downloadCount).toBeUndefined();
    expect(mapped.isFeatured).toBe(false);
    expect(mapped.sourceChannel).toBeUndefined();
  });
});

describe("mapTeamRecord", () => {
  test("maps the same market card fields as experts", () => {
    const mapped = mapTeamRecord(teamRecord({
      createUserName: "李四",
      orgName: "省专公司",
      constructionType: "外部生态",
      businessTypeName: "办公协同",
      usageCount: 3,
      downloadCount: 8,
      sourceChannel: "zhongtai_skill_hub",
    }));
    expect(mapped.createUserName).toBe("李四");
    expect(mapped.orgName).toBe("省专公司");
    expect(mapped.constructionType).toBe("external");
    expect(mapped.businessTypeName).toBe("办公协同");
    expect(mapped.usageCount).toBe(3);
    expect(mapped.downloadCount).toBe(8);
    expect(mapped.sourceChannel).toBe("zhongtai_skill_hub");
  });
});

describe("expert catalog card copy", () => {
  test("installed expert and team cards keep usage and download counts like uninstalled cards", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain("usageCount={entry.usageCount}");
    expect(source).toContain("downloadCount={entry.downloadCount}");
    expect(source).toContain("sourceChannel={entry.sourceChannel}");
    expect(source).toContain('t("experts.installed_badge")');
    expect(source).toContain('t("experts.summon_action")');
    expect(source).not.toContain("showCounts={!installedEntry}");
    expect(source).not.toContain('t("experts.use_now")');
    expect(source).not.toContain("isFeatured: entry.isFeatured");
  });
});

describe("market footer count hints", () => {
  test("usage and download stats hover with 使用数 / 下载数 arrow tooltips", () => {
    const source = readFileSync(new URL("./market-asset-card.tsx", import.meta.url), "utf8");
    expect(source).toContain("skills.market_usage_label");
    expect(source).toContain("skills.market_download_label");
    expect(source).toContain("showArrow");
    expect(source).toContain('side="bottom"');
  });

  test("title truncates without pushing the DID badge off the card", () => {
    const source = readFileSync(new URL("./market-asset-card.tsx", import.meta.url), "utf8");
    const header = source.slice(
      source.indexOf("export function MarketAssetCardHeader"),
      source.indexOf("export function MarketAssetFooterStat"),
    );
    expect(header).toContain("min-w-0 overflow-hidden");
    expect(header).toContain("w-max max-w-full");
    expect(header).not.toContain("min-w-0 flex-1 overflow-hidden");
    expect(header.indexOf("min-w-0 overflow-hidden")).toBeLessThan(header.indexOf("<AssetDidBadge"));
  });

  test("publisher line is second-level org only, never the author name", () => {
    const source = readFileSync(new URL("./market-asset-card.tsx", import.meta.url), "utf8");
    const header = source.slice(
      source.indexOf("export function MarketAssetCardHeader"),
      source.indexOf("export function MarketAssetFooterStat"),
    );
    expect(header).toContain("formatAssetPublisherLine(info.orgName)");
    expect(header).not.toContain("info.createUserName");
    expect(source).toContain("export function AssetContactLine");
    expect(source).toContain("formatAssetContactLine(createUserName, orgName)");
    expect(source).toContain("text-[14px] leading-[22px] text-[var(--mw-gray-3)]");
    expect(source).not.toContain("text-[12px] leading-5 text-[var(--mw-brand)]");
  });

  test("market cards share the 188px skill-card frame and the root-list download icon", () => {
    const source = readFileSync(new URL("./market-asset-card.tsx", import.meta.url), "utf8");
    expect(source).toContain("export const MARKET_ASSET_CARD_FRAME_CLASS");
    expect(source).toContain("h-[188px]");
    expect(source).toContain('export type MarketAssetCardLayout = "fixedFrame" | "fluid"');
    expect(source).toContain('layout = "fixedFrame"');
    expect(source).toContain("mb-1.5 flex h-6 shrink-0 flex-wrap items-center gap-3");
    expect(source).toContain('"h-10"');
    expect(source).toContain('"min-h-[36px]"');
    expect(source).toContain('text-[var(--mw-gray-1)]');
    expect(source).toContain('text-[var(--mw-gray-2)]');
    expect(source).toContain('muted ? "text-[var(--mw-gray-4)]"');
    expect(source).toContain("font-semibold");
    expect(source).toContain('"flex shrink-0 items-center gap-4 pt-2.5"');
    expect(source).toContain('"mt-3 flex items-center gap-4 pt-3"');
    expect(source).toContain('showDivider ? " border-t-[0.5px] border-[var(--mw-gray-7)]"');
    // 分割线「无领域不画」是 opt-in：默认 false 恒有线，防波及「我的技能」卡（历史缺陷）。
    expect(source).toContain("hideDividerWithoutDomain = false");
    expect(source).toContain("|| !hideDividerWithoutDomain");
    expect(source).toContain("px-4 pt-4 pb-2.5");
    expect(source).toContain("[font-family:var(--mw-font-family-cn)]");
    expect(source).not.toContain("min-h-[188px]");
    expect(source).not.toContain("h-[195px]");
    expect(source).not.toContain("mt-auto");
    expect(source).toContain("function DownloadCountIcon");
    expect(source).toContain("icon={DownloadCountIcon}");
    expect(source).not.toContain("icon={List}");
  });

  test("expert surfaces opt into fluid layout so skill fixedFrame spacing stays isolated", () => {
    const experts = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    const mine = readFileSync(new URL("./my-experts-page.tsx", import.meta.url), "utf8");
    expect(experts).toContain('layout="fluid"');
    expect(mine).toContain('layout="fluid"');
  });
});
