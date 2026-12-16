import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  dedupeMarketplaceSkills,
  filterSkillEntries,
  isMarketplaceSkillInstalled,
  isMarketplaceSkillTryEnabled,
  isSkillInstalledForInstalledTab,
  isUserCreatedSkill,
  isUserImportedSkillId,
  mergeMarketplaceSkills,
  onDemandCoreSkillEntries,
  overlaySkillCatalogFields,
  resolveMarketCopyEntry,
  resolveRepublishFingerprint,
  stripMarketDisplayFields,
  stripMarketOwnershipFields,
  usesExpertManagerInstallFlow,
  type SkillEntry,
  type SkillPublishRecord,
} from "./tabs-skills";
import { filterInstalledTabSkills, isOnDemandCoreSkillId } from "../shared/installed-skill-filter";
import { markSkillOrigin } from "../shared/skill-origin-marking";
import type { SkillPreset } from "../shared/builtin-presets";
import type { PresetSkill } from "../auth/mobilework-client";

const marketSkill: SkillEntry = {
  id: "market-id",
  assetId: "asset-1",
  name: "市场技能",
  description: "测试技能安装状态",
  category: "测试",
  source: "市场",
  trustLevel: "third_party",
  allowedTools: [],
  defaultEnabled: false,
};

describe("skill installation registry state", () => {
  test("deduplicates repeated marketplace records by logical skill id", () => {
    const duplicate: SkillEntry = { ...marketSkill };

    expect(dedupeMarketplaceSkills([marketSkill, duplicate])).toEqual([marketSkill]);
  });

  test("selects packaged on-demand core skills in manifest order", () => {
    const manifest = JSON.parse(readFileSync(new URL(
      "../../../../../desktop/resources/presets/manifest.json",
      import.meta.url,
    ), "utf8")) as { skills: PresetSkill[] };
    const coreSkills = onDemandCoreSkillEntries(manifest.skills);
    const expertManager = manifest.skills.find((skill) => skill.id === "mobilework-expert-manager");

    expect(coreSkills.map((skill) => skill.id)).toEqual([
      "mobilework-expert-manager",
      "mobilework-skill-creator",
    ]);
    expect(coreSkills[0]).toMatchObject({
      id: "mobilework-expert-manager",
      source: "MobileWork 内置",
      packaged: true,
      tags: ["效率工具"],
    });
    expect(expertManager).toMatchObject({
      packaged: true,
      dir: "mobilework-expert-manager",
    });
    expect(expertManager?.internal).not.toBe(true);
    expect(expertManager?.requiredAtStartup).not.toBe(true);
  });

  test("routes the opt-in expert manager through its consented installer", () => {
    const expertManager = {
      ...marketSkill,
      id: "mobilework-expert-manager",
      requiredAtStartup: false,
    };

    expect(usesExpertManagerInstallFlow(expertManager, new Set())).toBe(true);
    expect(usesExpertManagerInstallFlow(marketSkill, new Set())).toBe(false);
  });

  test("filters remaining skill tabs by localized search text and exact business type", () => {
    const skills: SkillEntry[] = [
      {
        ...marketSkill,
        id: "report-writer",
        name: "报告生成",
        description: "创建结构化报告",
        category: "文档生成",
        businessTypeName: "文档生成",
        tags: ["文档生成"],
      },
      {
        ...marketSkill,
        id: "data-analysis",
        name: "数据分析",
        description: "分析表格数据",
        category: "研究分析",
        businessTypeName: "研究分析",
        tags: ["研究分析"],
      },
    ];

    expect(filterSkillEntries(skills, "报告", "all").map((skill) => skill.id)).toEqual([
      "report-writer",
    ]);
    expect(filterSkillEntries(skills, "", "研究分析").map((skill) => skill.id)).toEqual([
      "data-analysis",
    ]);
    expect(filterSkillEntries(skills, "报告", "研究分析")).toEqual([]);
    expect(filterSkillEntries(skills, "", "all").map((skill) => skill.id)).toEqual([
      "report-writer",
      "data-analysis",
    ]);
  });

  test("scopes keyword search to skill name, creator and publishing org only", () => {
    const skills: SkillEntry[] = [
      {
        ...marketSkill,
        id: "report-writer",
        name: "报告生成",
        description: "创建结构化报告",
        category: "文档生成",
        businessTypeName: "文档生成",
        tags: ["文档生成"],
        source: "资产平台",
        createUserName: "张三",
        orgName: "政企事业部",
      },
      {
        ...marketSkill,
        id: "data-analysis",
        name: "数据分析",
        description: "分析表格数据",
        category: "研究分析",
        businessTypeName: "研究分析",
        tags: ["研究分析"],
        source: "资产平台",
        createUserName: "李四",
        orgName: "研究院",
      },
    ];

    // 命中：技能名
    expect(filterSkillEntries(skills, "报告", "all").map((skill) => skill.id)).toEqual([
      "report-writer",
    ]);
    // 命中：创建人
    expect(filterSkillEntries(skills, "李四", "all").map((skill) => skill.id)).toEqual([
      "data-analysis",
    ]);
    // 命中：创建机构
    expect(filterSkillEntries(skills, "政企", "all").map((skill) => skill.id)).toEqual([
      "report-writer",
    ]);

    // 不命中：描述
    expect(filterSkillEntries(skills, "结构化", "all")).toEqual([]);
    // 不命中：标签 / 分类
    expect(filterSkillEntries(skills, "文档生成", "all")).toEqual([]);
    // 不命中：来源
    expect(filterSkillEntries(skills, "资产平台", "all")).toEqual([]);
    // 不命中：跨字段拼接的伪命中（名称尾部「表」+ 创建人首字「李」不能连成词）
    expect(filterSkillEntries(skills, "表李", "all")).toEqual([]);
  });
  test("excludes on-demand core skills and legacy aliases from the installed tab", () => {
    const expertManager: SkillEntry = {
      ...marketSkill,
      id: "mobilework-expert-manager",
      name: "MobileWork 专家管理器",
      packaged: true,
    };
    const skillCreator: SkillEntry = {
      ...marketSkill,
      id: "mobilework-skill-creator",
      name: "MobileWork 技能创建器",
      packaged: true,
    };
    const legacySkillManager: SkillEntry = {
      ...marketSkill,
      id: "skill-manager",
      name: "Legacy skill manager",
    };
    const legacySkillCreator: SkillEntry = {
      ...marketSkill,
      id: "skill-creator",
      name: "Legacy skill creator",
    };
    const customSkill: SkillEntry = {
      ...marketSkill,
      id: "custom-skill",
      name: "自定义技能",
    };
    const packagedSkill: SkillEntry = {
      ...marketSkill,
      id: "packaged-skill",
      name: "普通 packaged 技能",
      packaged: true,
    };
    const uploadedSkill: SkillEntry = {
      ...marketSkill,
      id: "uploaded-skill",
      name: "上传技能",
      assetId: undefined,
      content: "uploaded skill content",
    };

    expect(isOnDemandCoreSkillId(expertManager.id)).toBe(true);
    expect(isOnDemandCoreSkillId(skillCreator.id)).toBe(true);
    expect(isOnDemandCoreSkillId(legacySkillManager.id)).toBe(true);
    expect(isOnDemandCoreSkillId(legacySkillCreator.id)).toBe(true);
    expect(isOnDemandCoreSkillId(customSkill.id)).toBe(false);
    expect(filterInstalledTabSkills([
      expertManager,
      skillCreator,
      legacySkillManager,
      legacySkillCreator,
      customSkill,
      packagedSkill,
      uploadedSkill,
    ])).toEqual([customSkill, packagedSkill, uploadedSkill]);
  });

  test("keeps on-demand core skills out of installed cards for every registry state", () => {
    const skills: SkillEntry[] = [
      { ...marketSkill, id: "mobilework-expert-manager" },
      { ...marketSkill, id: "mobilework-skill-creator" },
      { ...marketSkill, id: "custom-skill" },
    ];
    const overrides = {
      "mobilework-expert-manager": {
        installed: true,
        enabled: true,
        installFailed: false,
      },
      "mobilework-skill-creator": {
        installed: true,
        enabled: false,
        installFailed: true,
      },
      "custom-skill": {
        installed: true,
        enabled: false,
        installFailed: false,
      },
    };
    const allInstalled = skills.filter((skill) => isSkillInstalledForInstalledTab(skill, overrides));

    expect(allInstalled.map((skill) => skill.id)).toEqual([
      "mobilework-expert-manager",
      "mobilework-skill-creator",
      "custom-skill",
    ]);
    expect(filterInstalledTabSkills(allInstalled).map((skill) => skill.id)).toEqual([
      "custom-skill",
    ]);
  });

  test("keeps a failed install visible but allows the market action to retry", () => {
    const overrides = {
      "market-id": {
        installed: true,
        enabled: false,
        installFailed: true,
        custom: marketSkill,
      },
    };

    expect(isSkillInstalledForInstalledTab(marketSkill, overrides)).toBe(true);
    expect(isMarketplaceSkillInstalled(marketSkill, overrides)).toBe(false);
    expect(filterInstalledTabSkills([marketSkill], overrides)).toEqual([]);
  });

  test("hides manifest preset skills from the installed tab unless the user installed them", () => {
    const requiredSkill: SkillEntry = {
      ...marketSkill,
      id: "cmit-browser",
      assetId: undefined,
      packaged: true,
    };
    const optionalPreset: SkillEntry = {
      ...marketSkill,
      id: "chinese-official-writing",
      assetId: undefined,
      packaged: true,
    };
    const importedPreset: SkillEntry = {
      ...marketSkill,
      id: "github",
      assetId: undefined,
      packaged: true,
    };
    const aliasSkill: SkillEntry = { ...marketSkill, id: " mindmap ", assetId: undefined };
    const plainSkill: SkillEntry = { ...marketSkill, id: "custom-skill", assetId: undefined };

    // 预设技能（系统必需 + 预置可选）默认隐藏；但用户主动导入/市场安装的同名技能仍展示（SKL-38）。
    const overrides = {
      "cmit-browser": {
        installed: true,
        custom: { ...marketSkill, id: "cmit-browser", assetId: "asset-sys" },
      },
      github: {
        installed: true,
        custom: { ...marketSkill, id: "github", origin: "user_import" as const },
      },
    };
    expect(filterInstalledTabSkills(
      [requiredSkill, optionalPreset, importedPreset, aliasSkill, plainSkill],
      overrides,
      { presetSkillIds: new Set(["cmit-browser", "chinese-official-writing", "github", "mindmap"]) },
    ).map((skill) => skill.id)).toEqual(["cmit-browser", "github", "custom-skill"]);
  });

  test("hides bundled expert/team skills unless deliberately installed by the user", () => {
    const bundledSkill: SkillEntry = {
      ...marketSkill,
      id: "deepinsight-light-common",
      assetId: undefined,
    };
    const uploadedSkill: SkillEntry = { ...marketSkill, id: "uploaded-bundled", assetId: undefined };
    const marketCopySkill: SkillEntry = { ...marketSkill, id: "market-bundled" };
    const overrides = {
      "uploaded-bundled": {
        installed: true,
        custom: { ...uploadedSkill, name: "上传技能", origin: "user_import" as const },
      },
      "market-bundled": {
        installed: true,
        custom: { ...marketCopySkill, name: "市场技能", assetId: "asset-9" },
      },
    };

    expect(filterInstalledTabSkills(
      [bundledSkill, uploadedSkill, marketCopySkill],
      overrides,
      {
        bundledExpertSkillIds: new Set([
          "deepinsight-light-common",
          "uploaded-bundled",
          "market-bundled",
        ]),
      },
    ).map((skill) => skill.id)).toEqual(["uploaded-bundled", "market-bundled"]);
  });

  test("hides expert-origin skills regardless of the bundled list, market installs still show", () => {
    const expertMarked: SkillEntry = { ...marketSkill, id: "expert-marked", assetId: undefined };
    const expertBundled: SkillEntry = { ...marketSkill, id: "expert-bundled", assetId: undefined };
    const marketBundled: SkillEntry = { ...marketSkill, id: "market-bundled", assetId: undefined };
    const legacyBundled: SkillEntry = { ...marketSkill, id: "legacy-bundled", assetId: undefined };
    const overrides = {
      // 不在随包清单里、但打标为专家来源 → 仍隐藏（三源清单可能漏掉已卸载/换版的包）
      "expert-marked": {
        installed: true,
        custom: { ...expertMarked, name: "专家来源", origin: "expert" as const },
      },
      // 随包清单内、打标为专家来源 → 隐藏
      "expert-bundled": {
        installed: true,
        custom: { ...expertBundled, name: "随包专家来源", origin: "expert" as const },
      },
      // 随包清单内、市场安装（带 assetId）→ 按用户主动安装展示
      "market-bundled": {
        installed: true,
        custom: { ...marketBundled, name: "市场来源", origin: "market" as const, assetId: "asset-9" },
      },
      // 存量条目：只有 assetId、没有 origin 打标 → 展示
      "legacy-bundled": {
        installed: true,
        custom: { ...legacyBundled, name: "存量市场来源", assetId: "asset-10" },
      },
    };

    expect(filterInstalledTabSkills(
      [expertMarked, expertBundled, marketBundled, legacyBundled],
      overrides,
      { bundledExpertSkillIds: new Set(["expert-bundled", "market-bundled", "legacy-bundled"]) },
    ).map((skill) => skill.id)).toEqual(["market-bundled", "legacy-bundled"]);
  });

  test("grays marketplace try-out when the installed skill is disabled", () => {
    expect(isMarketplaceSkillTryEnabled(marketSkill, {
      "market-id": { installed: true, enabled: false },
    })).toBe(false);
    expect(isMarketplaceSkillTryEnabled(marketSkill, {
      "market-id": { installed: true, enabled: true },
    })).toBe(true);
  });

  test("recognizes an installed asset when the engine resolves a different id", () => {
    const resolvedSkill: SkillEntry = { ...marketSkill, id: "engine-id" };
    const overrides = {
      "market-id": {
        installed: false,
        enabled: false,
        installFailed: false,
        custom: marketSkill,
      },
      "engine-id": {
        installed: true,
        enabled: true,
        installFailed: false,
        custom: resolvedSkill,
      },
    };

    expect(isMarketplaceSkillInstalled(marketSkill, overrides)).toBe(true);
    expect(isSkillInstalledForInstalledTab(resolvedSkill, overrides)).toBe(true);
    expect(isSkillInstalledForInstalledTab(marketSkill, overrides)).toBe(false);
    expect(isMarketplaceSkillTryEnabled(marketSkill, overrides)).toBe(true);
    expect(isMarketplaceSkillTryEnabled(marketSkill, {
      ...overrides,
      "engine-id": { ...overrides["engine-id"], enabled: false },
    })).toBe(false);
  });

  test("does not treat a locally published skill as an installed market copy", () => {
    // 本地自己上架技能与市场资产同键：注册入参 assetId = SKILL.md frontmatter name
    // （本地技能 id 的 slug），故市场卡片 id 与本地技能 id 相同，但本地条目不代表市场副本。
    const marketA: SkillEntry = { ...marketSkill, id: "sdd", assetId: "sdd", name: "sdd" };
    const localSkill: SkillEntry = {
      id: "sdd",
      name: "sdd",
      description: "本地已上架技能",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    };
    const localPublished = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: { ...localSkill, isRegister: true, registeredAssetId: "sdd" },
    };

    expect(isMarketplaceSkillInstalled(marketA, { sdd: localPublished })).toBe(false);

    // 市场副本装在后缀目录（hash8）上，custom.assetId 指向资产 id，才算已安装。
    const marketCopy = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: { ...marketA, id: "sdd-3f9a2c1d" },
    };
    const overrides = { sdd: localPublished, "sdd-3f9a2c1d": marketCopy };

    expect(isMarketplaceSkillInstalled(marketA, overrides)).toBe(true);
    expect(isMarketplaceSkillTryEnabled(marketA, overrides)).toBe(true);
    expect(isMarketplaceSkillTryEnabled(marketA, {
      ...overrides,
      "sdd-3f9a2c1d": { ...marketCopy, enabled: false },
    })).toBe(false);
  });

  test("marks user-imported entries and detects them without breaking local-owned checks", () => {
    // 上传导入完成后打 user_import 标记；reconcile 对账回填的快照（agent 落盘同形）无标记，
    // 仅靠 origin 区分，且打标不得破坏「本机自有」既有判定（上架入口仍开放）。
    const localSkill: SkillEntry = {
      id: "imported-skill",
      name: "imported-skill",
      description: "上传导入技能",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    };
    const reconciledEntry = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: localSkill,
    };

    const marked = markSkillOrigin(reconciledEntry, "user_import");
    expect(marked.custom?.origin).toBe("user_import");
    expect(marked.custom).toMatchObject({ id: "imported-skill", source: "本地安装" });
    expect(isUserImportedSkillId("imported-skill", { "imported-skill": marked })).toBe(true);

    // agent 落盘/对账回填的同形快照无标记，不误判。
    expect(isUserImportedSkillId("imported-skill", { "imported-skill": reconciledEntry })).toBe(false);
    // 无 custom 的条目不打标、不构造空快照。
    const bareEntry: { installed: boolean; enabled: boolean; custom?: SkillPreset } = {
      installed: true,
      enabled: true,
    };
    expect(markSkillOrigin(bareEntry, "user_import")).toEqual(bareEntry);
    expect(markSkillOrigin(undefined, "user_import")).toEqual({});

    // 打标保留既有发布记录字段（编辑透传前后的 custom 结构一致）。
    const published = markSkillOrigin(
      {
        installed: true,
        enabled: true,
        installFailed: false,
        custom: { ...localSkill, isRegister: true, registeredAssetId: "imported-skill" },
      },
      "user_import",
    );
    expect(published.custom?.isRegister).toBe(true);
    expect(published.custom?.registeredAssetId).toBe("imported-skill");
    expect(isUserCreatedSkill(localSkill, { "imported-skill": marked })).toBe(true);
  });

  test("markSkillOrigin honors source priority across expert / market / user_import", () => {
    // 打标优先级（打标体系见 skill-origin-marking）：用户显式动作（user_import/market）
    // 一旦写入不被覆盖；expert 只在缺省或已是 expert 时写（已是 expert 允许刷新 originRef）。
    const entry = (overrides?: Partial<SkillEntry>) => {
      const custom: SkillEntry = {
        id: "s",
        name: "s",
        description: "测试技能",
        category: "测试",
        source: "来源",
        trustLevel: "third_party",
        allowedTools: [],
        defaultEnabled: false,
        ...overrides,
      };
      return { installed: true, enabled: true, custom };
    };

    // 缺省 → expert 写入 origin + originRef。
    const expertMarked = markSkillOrigin(entry(), "expert", "deepinsight-expert");
    expect(expertMarked.custom?.origin).toBe("expert");
    expect(expertMarked.custom?.originRef).toBe("deepinsight-expert");
    // 无 originRef 的 expert 打标不写 originRef 字段。
    const expertNoRef = markSkillOrigin(entry(), "expert");
    expect(expertNoRef.custom?.origin).toBe("expert");
    expect("originRef" in (expertNoRef.custom ?? {})).toBe(false);

    // user_import / market 是用户显式动作：expert 打标不覆盖。
    const userOwned = entry({ origin: "user_import" });
    expect(markSkillOrigin(userOwned, "expert", "deepinsight-expert").custom?.origin).toBe("user_import");
    const marketOwned = entry({ assetId: "asset-1", origin: "market" });
    expect(markSkillOrigin(marketOwned, "expert", "deepinsight-expert").custom?.origin).toBe("market");

    // 已是 expert：允许刷新包标识（包可换版本/换包）。
    const refreshed = markSkillOrigin(entry({ origin: "expert", originRef: "old-expert" }), "expert", "new-expert");
    expect(refreshed.custom?.origin).toBe("expert");
    expect(refreshed.custom?.originRef).toBe("new-expert");

    // user_import / market 显式打标直接写入（发起方即用户动作，覆盖旧标记）。
    const reImported = markSkillOrigin(marketOwned, "user_import");
    expect(reImported.custom?.origin).toBe("user_import");
  });

  test("does not treat a locally imported unpublished skill as an installed market copy", () => {
    // 本地导入（从未上架）技能与市场资产同键：custom 存在且无 assetId 即本机自有，
    // 条目只代表本地技能本身，市场卡片不得据此显示「已安装」。
    const marketA: SkillEntry = { ...marketSkill, id: "sdd", assetId: "sdd", name: "sdd" };
    const localSkill: SkillEntry = {
      id: "sdd",
      name: "sdd",
      description: "本地导入技能",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    };
    const localImported = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: localSkill,
    };

    expect(isMarketplaceSkillInstalled(marketA, { sdd: localImported })).toBe(false);

    // 市场副本装在后缀目录（hash8）上才算已安装；详情/试一试也只解析到副本。
    const marketCopy: SkillEntry = { ...marketA, id: "sdd-3f9a2c1d" };
    const overrides = {
      sdd: localImported,
      "sdd-3f9a2c1d": {
        installed: true,
        enabled: true,
        installFailed: false,
        custom: marketCopy,
      },
    };

    expect(isMarketplaceSkillInstalled(marketA, overrides)).toBe(true);
    expect(resolveMarketCopyEntry(marketA, overrides, [marketCopy])?.id).toBe("sdd-3f9a2c1d");
  });

  test("still honours a publish record stored at the entry level", () => {
    // 条目层 isRegister 是防御性兼容分支（无已知写入方，删除条件见 isLocalOwnedOverride
    // 的 TODO）：既然保留它，就必须有用例锁住，否则分支坏掉测试也不会红。
    const marketA: SkillEntry = { ...marketSkill, id: "sdd", assetId: "sdd", name: "sdd" };
    const localSkill: SkillEntry = {
      id: "sdd",
      name: "sdd",
      description: "本地已上架技能（老数据形态）",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    };
    const legacyEntry = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: localSkill,
      isRegister: true,
    };

    expect(isMarketplaceSkillInstalled(marketA, { sdd: legacyEntry })).toBe(false);

    // 后缀副本仍然认：兼容分支只影响同键条目，不改变副本判定。
    const overrides = {
      sdd: legacyEntry,
      "sdd-3f9a2c1d": {
        installed: true,
        enabled: true,
        installFailed: false,
        custom: { ...marketA, id: "sdd-3f9a2c1d" },
      },
    };
    expect(isMarketplaceSkillInstalled(marketA, overrides)).toBe(true);
  });

  test("resolves a market card to its market copy instead of the same-key local skill", () => {
    // 市场卡片 id = 注册时的 assetId（SKILL.md frontmatter name），与本地自己上架技能同键；且 overlaySkillCatalogFields
    // 会给本地条目反查补上 assetId。故详情/试一试都不能按 id/assetId 反查，否则命中本地技能。
    const marketA: SkillEntry = { ...marketSkill, id: "sdd", assetId: "sdd", name: "sdd" };
    const localSkill: SkillEntry = {
      id: "sdd",
      name: "sdd",
      description: "本地已上架技能",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    };
    const localPublished = {
      installed: true,
      enabled: true,
      installFailed: false,
      custom: { ...localSkill, isRegister: true, registeredAssetId: "sdd" },
    };
    const localOverlaid = overlaySkillCatalogFields(
      localSkill,
      new Map<string, SkillEntry>([["sdd", marketA]]),
    );

    // 只装了本地自己上架的技能：市场卡片没有副本，详情走资产接口。
    expect(localOverlaid.assetId).toBe("sdd");
    expect(resolveMarketCopyEntry(marketA, { sdd: localPublished }, [localOverlaid])).toBeNull();

    // 市场副本装在后缀目录：即便本地条目排在前、且带上了 assetId，也只认后缀键副本。
    const marketCopy: SkillEntry = { ...marketA, id: "sdd-3f9a2c1d" };
    const overrides = {
      sdd: localPublished,
      "sdd-3f9a2c1d": {
        installed: true,
        enabled: true,
        installFailed: false,
        custom: marketCopy,
      },
    };

    expect(resolveMarketCopyEntry(marketA, overrides, [localOverlaid, marketCopy])?.id)
      .toBe("sdd-3f9a2c1d");
  });
});

describe("overlaySkillCatalogFields", () => {
  const catalogSkill: SkillEntry = {
    ...marketSkill,
    createUserName: "张三",
    orgName: "广州公司",
    constructionType: "headquarters",
    businessTypeName: "财务",
    isFeatured: true,
    didContent: "did:cmt:example",
    sourceChannel: "zhongtai_skill_hub",
    usageCount: 12,
    createdTime: "2026-01-02T00:00:00.000Z",
  };

  test("fills missing display fields from the market catalog by assetId", () => {
    const catalog = new Map<string, SkillEntry>([[catalogSkill.assetId ?? "", catalogSkill]]);
    const overlaid = overlaySkillCatalogFields(marketSkill, catalog);
    expect(overlaid.createUserName).toBe("张三");
    expect(overlaid.orgName).toBe("广州公司");
    expect(overlaid.constructionType).toBe("headquarters");
    expect(overlaid.businessTypeName).toBe("财务");
    expect(overlaid.isFeatured).toBe(true);
    expect(overlaid.didContent).toBe("did:cmt:example");
    expect(overlaid.sourceChannel).toBe("zhongtai_skill_hub");
    expect(overlaid.usageCount).toBe(12);
    expect(overlaid.createdTime).toBe("2026-01-02T00:00:00.000Z");
  });

  test("matches catalog by skill id when assetId is missing", () => {
    const local: SkillEntry = { ...marketSkill, assetId: undefined };
    const catalog = new Map<string, SkillEntry>([[catalogSkill.id, catalogSkill]]);
    expect(overlaySkillCatalogFields(local, catalog).orgName).toBe("广州公司");
  });

  test("keeps local fields when the catalog also has values", () => {
    const local: SkillEntry = {
      ...marketSkill,
      createUserName: "本地用户",
      orgName: "本地组织",
      businessTypeName: "研发",
    };
    const catalog = new Map<string, SkillEntry>([[catalogSkill.assetId ?? "", catalogSkill]]);
    const overlaid = overlaySkillCatalogFields(local, catalog);
    expect(overlaid.createUserName).toBe("本地用户");
    expect(overlaid.orgName).toBe("本地组织");
    expect(overlaid.businessTypeName).toBe("研发");
  });

  test("clears a stale local featured flag when the catalog no longer features the asset", () => {
    const localFeatured: SkillEntry = { ...marketSkill, isFeatured: true };
    const catalog = new Map<string, SkillEntry>([[
      catalogSkill.assetId ?? "",
      { ...catalogSkill, isFeatured: false },
    ]]);
    expect(overlaySkillCatalogFields(localFeatured, catalog).isFeatured).toBe(false);
  });

  test("keeps the local featured flag when the catalog omits isFeatured", () => {
    const localFeatured: SkillEntry = { ...marketSkill, isFeatured: true };
    const catalog = new Map<string, SkillEntry>([[
      catalogSkill.assetId ?? "",
      { ...marketSkill, isFeatured: undefined },
    ]]);
    expect(overlaySkillCatalogFields(localFeatured, catalog).isFeatured).toBe(true);
  });

  test("returns the skill unchanged when the catalog has no match", () => {
    expect(overlaySkillCatalogFields(marketSkill, new Map())).toEqual(marketSkill);
  });
});

describe("stripMarketDisplayFields", () => {
  test("clears market display fields overlaid onto a local user-published skill", () => {
    // overlaySkillCatalogFields 按 id 反查会把同名市场资产的 DID/发布人补到本地已上架条目上；
    // 卡片与已安装详情页共用清洗后的条目，避免本地卡片详情页显示市场认证 DID。
    const overlaid = overlaySkillCatalogFields(
      { ...marketSkill, id: "test-skill-01", assetId: undefined },
      new Map<string, SkillEntry>([["test-skill-01", {
        ...marketSkill,
        id: "test-skill-01",
        didContent: "did:cmt:example",
        createUserName: "张三",
        orgName: "广州公司",
        constructionType: "headquarters",
        businessTypeName: "财务",
        sourceChannel: "zhongtai_skill_hub",
      }]]),
    );
    expect(overlaid.didContent).toBe("did:cmt:example");
    const stripped = stripMarketDisplayFields(overlaid);

    expect(stripped.didContent).toBeUndefined();
    expect(stripped.createUserName).toBeUndefined();
    expect(stripped.orgName).toBeUndefined();
    expect(stripped.constructionType).toBeUndefined();
    expect(stripped.businessTypeName).toBeUndefined();
    expect(stripped.sourceChannel).toBeUndefined();
    expect(stripped.id).toBe("test-skill-01");
  });
});

describe("stripMarketOwnershipFields", () => {
  test("clears market ownership fields when a local import reuses an uninstalled market skill id", () => {
    // 卸载市场技能留下的「墓碑」快照仍带着市场归属字段；本地导入同名技能后不清洗的话，
    // 技能会继续按市场安装渲染，且上架入口被判为非用户创建技能而关闭。
    const tombstone: SkillEntry = {
      ...marketSkill,
      id: "weekly-report",
      name: "weekly-report",
      icon: "asset-icon",
      iconDownloadUrl: "https://example.com/icon.png",
      tags: ["效率工具"],
      isFeatured: true,
      didContent: "did:cmt:example",
      sourceChannel: "zhongtai_skill_hub",
      createUserName: "张三",
      orgName: "广州公司",
      constructionType: "headquarters",
      businessTypeName: "财务",
      usageCount: 12,
      downloadCount: 3,
      createdTime: "2026-01-02T00:00:00.000Z",
    };

    const stripped = stripMarketOwnershipFields(tombstone);

    expect(stripped.assetId).toBeUndefined();
    expect(stripped.icon).toBeUndefined();
    expect(stripped.iconDownloadUrl).toBeUndefined();
    expect(stripped.tags).toBeUndefined();
    expect(stripped.isFeatured).toBeUndefined();
    expect(stripped.didContent).toBeUndefined();
    expect(stripped.sourceChannel).toBeUndefined();
    expect(stripped.createUserName).toBeUndefined();
    expect(stripped.orgName).toBeUndefined();
    expect(stripped.constructionType).toBeUndefined();
    expect(stripped.businessTypeName).toBeUndefined();
    expect(stripped.usageCount).toBeUndefined();
    expect(stripped.downloadCount).toBeUndefined();
    expect(stripped.createdTime).toBeUndefined();
    expect(stripped.source).toBe("本地安装");
    expect(stripped.category).toBe("本地技能");
    expect(isUserCreatedSkill(stripped, {
      "weekly-report": { installed: true, enabled: true, custom: stripped },
    })).toBe(true);
  });

  test("keeps publish records owned by the publish flow", () => {
    const published: SkillEntry & SkillPublishRecord = {
      ...marketSkill,
      assetId: "sdd",
      isRegister: true,
      registeredAssetId: "sdd",
      assetStatus: "reviewing",
      assetInfoId: "info-1",
      workOrderId: "wo-1",
      contentMd5: "md5-1",
    };

    expect(stripMarketOwnershipFields(published)).toMatchObject({
      isRegister: true,
      registeredAssetId: "sdd",
      assetStatus: "reviewing",
      assetInfoId: "info-1",
      workOrderId: "wo-1",
      contentMd5: "md5-1",
    });
  });
});

describe("resolveRepublishFingerprint", () => {
  const publishedCustom: SkillEntry & SkillPublishRecord = {
    ...marketSkill,
    name: "旧技能名",
    isRegister: true,
    registeredAssetId: "test-skill",
    contentMd5: "md5-published",
  };

  test("swaps the published fingerprint for a sentinel when the display name changed so the skill flags as unsynced", () => {
    // 名称编辑不落盘（指纹比对不变），但下次上架会以新名注册 assetName——
    // 必须把指纹改写为哨兵（不能清空：比对候选集要求 contentMd5 存在，清空会移出检测），
    // 让「审批中（未同步）」提示重新上架。
    expect(resolveRepublishFingerprint(publishedCustom, "新技能名")).toBe("stale-name-changed");
  });

  test("keeps the published fingerprint when the name is unchanged", () => {
    expect(resolveRepublishFingerprint(publishedCustom, "旧技能名")).toBe("md5-published");
  });

  test("never invents a fingerprint for skills that were never published", () => {
    expect(resolveRepublishFingerprint(undefined, "任意名")).toBeUndefined();
    const unpublished: SkillEntry & SkillPublishRecord = { ...marketSkill };
    expect(resolveRepublishFingerprint(unpublished, "任意名")).toBeUndefined();
  });
});

describe("installed skill card copy", () => {
  test("does not render usage or download counts on installed skill cards", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const installed = source.slice(source.indexOf("function InstalledSkillCard"), source.indexOf("function MarketSkillCard"));
    expect(installed).toContain("showCounts={false}");
    expect(installed).toContain("sourceChannel={skill.sourceChannel}");
    expect(installed).not.toContain("usageCount=");
    expect(installed).not.toContain("downloadCount=");
    expect(installed).toContain("MARKET_ASSET_CARD_FRAME_CLASS");
  });

  test("installed skill cards follow MasterGo 806:40235 closed bg, circle avatar, footer reinstall", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const avatar = source.slice(source.indexOf("function SkillAvatarTile"), source.indexOf("export function SkillsTabContent"));
    expect(avatar).toContain("MarketAssetAvatar");
    expect(avatar).toContain("muted={muted}");
    const avatarTile = readFileSync(new URL("./workspace-ui.tsx", import.meta.url), "utf8");
    expect(avatarTile).toContain('shape="circle"');
    expect(avatarTile).toContain("rgba(131, 199, 252, 0.16)");
    expect(avatarTile).toContain("text-[#1C91FB]");
    // 关停且无图：Gray6 底、Gray4 字。有图仍叠半透明灰罩。
    expect(avatarTile).toContain("var(--mw-gray-6)");
    expect(avatarTile).toContain("text-[var(--mw-gray-4)]");
    expect(avatarTile).toContain("bg-[var(--mw-gray-10)]/70");
    const installed = source.slice(source.indexOf("function InstalledSkillCard"), source.indexOf("function MarketSkillCard"));
    expect(installed).toContain('dimmed ? "bg-[var(--mw-gray-10)]"');
    expect(installed).toContain("muted={dimmed}");
    expect(installed).not.toContain("grayscale");
    expect(installed).toContain("contain-intrinsic-size:auto_188px");
    expect(installed).toContain('t("skills.reinstall")');
    expect(installed).toContain("h-[26px] px-2 text-[14px] leading-[22px]");
    // 重新安装在 footer trailing，不再用 mt-2 挂在内容区下方。
    expect(installed).not.toContain("mt-2 flex items-center gap-2");
  });

  test("keeps usage and download counts on already-installed market cards", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const market = source.slice(source.indexOf("function MarketSkillCard"), source.indexOf("function MarketGrid"));
    expect(market).toContain("usageCount={skill.usageCount}");
    expect(market).toContain("downloadCount={skill.downloadCount}");
    expect(market).toContain("sourceChannel={skill.sourceChannel}");
    expect(market).not.toContain("showCounts={!installed}");
    expect(market).toContain("MARKET_ASSET_CARD_FRAME_CLASS");
    expect(market).not.toContain("AssetDownloadProgress");
    expect(market).toContain("skillCardInstallProgress(download ?? undefined)");
    const installButton = source.slice(source.indexOf("function SkillInstallButton"), source.indexOf("function SkillCardHeader"));
    expect(installButton).toContain("WorkspaceDownloadProgressRing");
    expect(installButton).not.toContain("border-[var(--mw-brand)]");
    expect(installButton).not.toContain("text-[var(--mw-brand)] disabled:opacity-100");
    expect(installButton).toContain("text-[var(--mw-gray-3)] disabled:opacity-100");
    expect(installButton).not.toContain('className="size-4 text-[var(--mw-brand)]"');
    expect(source).toContain("CatalogSortToggle");
    expect(source).toContain("sortCatalogEntries");
  });

  test("places filter pills below the skill market sub-tabs on a white pane", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const catalog = source.slice(
      source.indexOf("筛选 pills 在「技能市场 / 已安装技能」Tab 标题下面"),
      source.indexOf("function SkillsEmptyState"),
    );
    expect(catalog.indexOf("<SubTabs")).toBeGreaterThan(-1);
    expect(catalog.indexOf("<FilterPills")).toBeGreaterThan(catalog.indexOf("<SubTabs"));
    expect(catalog).not.toContain("underline={false}");
    expect(catalog).toContain("WORKSPACE_SUBHEAD_OFFSET_CLASS");
    expect(catalog).toContain('bg-[var(--mw-surface)]');
    expect(catalog).not.toContain("bg-[var(--mw-workspace-bg)]");
  });

  test("disables 试一试 and 去试试 when the skill is turned off or 未生效", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    expect(source).toContain("if (!isEnabled(skill)) return");
    expect(source).toContain("tryEnabled={isMarketplaceSkillTryEnabled(s, installedIds)}");
    // 未生效（pending）与未启用一样置灰：试一试/去试试都会预填 `[skill x]` 胶囊，而引擎还没拾取。
    expect(source).toContain("tryEnabled={tryEnabled && !pending}");
    expect(source).toContain("disabled={!tryEnabled}");
    expect(source).toContain("disabled={!enabled || pending}");
    expect(source).toContain("请先启用技能");
    expect(source).toContain("pendingSkillIds={pendingSkillIds}");
  });

  test("skill detail shows the full contact line, not the second-level org card line", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const detail = source.slice(source.indexOf("function SkillDetailPage"), source.length);
    expect(detail).toContain("AssetContactLine");
    expect(detail).toContain("createUserName={skill.createUserName}");
    expect(detail).toContain("orgName={skill.orgName}");
    expect(detail).not.toContain("formatSkillPublisherLine");
    expect(detail).not.toContain("formatAssetPublisherLine");
  });

  test("skill detail follows the 9.29 layout: 40px pad, outlined back, breadcrumb, gray-10 body", () => {
    const source = readFileSync(new URL("./tabs-skills.tsx", import.meta.url), "utf8");
    const fields = source.slice(source.indexOf("function SkillDetailField"), source.indexOf("function SkillDetailPage"));
    const detail = source.slice(source.indexOf("function SkillDetailPage"), source.length);
    expect(detail).toContain("px-10");
    expect(detail).toContain("技能 / ");
    expect(detail).toContain("技能详情");
    expect(detail).toContain("ChevronLeft");
    expect(detail).toContain("返回");
    expect(detail).not.toContain("返回全部技能");
    expect(detail).not.toContain("WorkspaceBackLink");
    expect(detail).toContain("bg-[var(--mw-gray-10)]");
    expect(detail).toContain("rounded-xl");
    expect(detail).toContain("p-6");
    expect(detail).toContain("flex flex-col gap-4");
    expect(detail).not.toContain("bg-[var(--mw-gray-9)]");
    expect(fields).toContain("text-[14px] font-semibold leading-[22px]");
    expect(fields).toContain("text-[14px] leading-6");
    expect(detail).toContain("h-[18px] w-[21px]");
    expect(detail).toContain("gap-1.5");
    expect(detail).not.toContain("size-[21px]");
    expect(detail).toContain("border-[1px]");
    expect(detail).toContain("w-[72px]");
    expect(detail).toContain("h-8");
    expect(detail).toContain("[font-family:var(--mw-font-family-cn)]");
    expect(fields).toContain("[font-family:var(--mw-font-family-cn)]");
  });
});
