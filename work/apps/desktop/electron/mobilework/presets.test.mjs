import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { applyPresetTeamDisplayNames, readExpertsManifest, readStoreExpertSkillRefs, readTeamsManifest } from "./presets.mjs";

/** presetsDir() 优先认 MOBILEWORK_PRESETS_DIR（需存在顶层 manifest.json，否则回退仓库资源目录），
 * 用临时目录喂养：manifest=null 时仅写顶层占位（无 teams/manifest.json）。 */
async function withPresetsRoot(manifest, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-presets-"));
  try {
    await writeFile(path.join(root, "manifest.json"), JSON.stringify({ version: 1 }));
    if (manifest) {
      await mkdir(path.join(root, "teams"), { recursive: true });
      await writeFile(path.join(root, "teams", "manifest.json"), JSON.stringify(manifest));
    }
    const previous = process.env.MOBILEWORK_PRESETS_DIR;
    process.env.MOBILEWORK_PRESETS_DIR = root;
    try {
      return await run();
    } finally {
      if (previous === undefined) delete process.env.MOBILEWORK_PRESETS_DIR;
      else process.env.MOBILEWORK_PRESETS_DIR = previous;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 相对路径 → 内容 的文件布局喂养 presetsDir()，content 为对象时序列化成 JSON。 */
async function withPresetFiles(files, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-presets-"));
  try {
    await writeFile(path.join(root, "manifest.json"), JSON.stringify({ version: 1 }));
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, typeof content === "string" ? content : JSON.stringify(content));
    }
    const previous = process.env.MOBILEWORK_PRESETS_DIR;
    process.env.MOBILEWORK_PRESETS_DIR = root;
    try {
      return await run();
    } finally {
      if (previous === undefined) delete process.env.MOBILEWORK_PRESETS_DIR;
      else process.env.MOBILEWORK_PRESETS_DIR = previous;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const MANIFEST = {
  version: 1,
  teams: [
    { slug: "deepinspect", name: "智慧巡察专家团" },
    { slug: "deeptrading-agent-team", name: "财经专家团" },
  ],
};

const CATALOG_ENTRIES = [
  { id: "preset:deepinspect", kind: "preset", slug: "deepinspect", packageType: "team", name: "AI+巡查专家团" },
  { id: "preset:deeptrading-agent-team", kind: "preset", slug: "deeptrading-agent-team", packageType: "team", name: "DeepTrading Agent Team 财经分析专家团" },
  // 非团队 / 非内置条目一律不覆盖
  { id: "preset:zhengqi-visit-intel", kind: "preset", slug: "zhengqi-visit-intel", packageType: "expert", name: "保持原名" },
  { id: "personal:mine", kind: "personal", slug: "deepinspect", packageType: "team", name: "同名个人团" },
  // manifest 未登记的内置团队保持包内原名
  { id: "preset:unregistered", kind: "preset", slug: "unregistered", packageType: "team", name: "未登记团队" },
];

describe("applyPresetTeamDisplayNames", () => {
  it("preset 团队条目按 slug 用 manifest 显示名覆盖 expert.json 原名", async () => {
    await withPresetsRoot(MANIFEST, async () => {
      const result = await applyPresetTeamDisplayNames(CATALOG_ENTRIES);
      assert.deepEqual(
        result.map((entry) => entry.name),
        ["智慧巡察专家团", "财经专家团", "保持原名", "同名个人团", "未登记团队"],
      );
    });
  });

  it("名字已一致时原样返回，不产生新对象", async () => {
    await withPresetsRoot(MANIFEST, async () => {
      const entries = [{ id: "preset:deepinspect", kind: "preset", slug: "deepinspect", packageType: "team", name: "智慧巡察专家团" }];
      const result = await applyPresetTeamDisplayNames(entries);
      assert.equal(result[0], entries[0]);
    });
  });

  it("teams/manifest.json 缺失时全部保持原名", async () => {
    await withPresetsRoot(null, async () => {
      const result = await applyPresetTeamDisplayNames(CATALOG_ENTRIES);
      assert.deepEqual(result, CATALOG_ENTRIES);
    });
  });

  it("空入参直接返回", async () => {
    await withPresetsRoot(MANIFEST, async () => {
      assert.deepEqual(await applyPresetTeamDisplayNames([]), []);
      assert.equal(await applyPresetTeamDisplayNames(null), null);
    });
  });
});

describe("readTeamsManifest / readExpertsManifest skills 聚合", () => {
  it("团队包聚合 common_skills + skills[].name 并去重", async () => {
    await withPresetFiles({
      "teams/manifest.json": { version: 1, teams: [{ slug: "demo-team", name: "示例团" }] },
      "teams/demo-team/expert.json": {
        slug: "demo-team",
        common_skills: ["report-render"],
        skills: [
          { name: "deepinsight-light-common", origin: "uploaded", edit_policy: "preserved" },
          { name: "report-render" },
        ],
      },
    }, async () => {
      const { teams } = await readTeamsManifest();
      assert.deepEqual(teams[0].skills, ["report-render", "deepinsight-light-common"]);
    });
  });

  it("专家包聚合 common_skills + agent.skills", async () => {
    await withPresetFiles({
      "experts/manifest.json": { version: 1, experts: [{ id: "demo-expert", name: "示例专家" }] },
      "experts/demo-expert/expert.json": {
        id: "demo-expert",
        common_skills: ["demo-expert-common"],
        agent: { id: "demo-expert", skills: ["mermaid-render"] },
      },
    }, async () => {
      const { experts } = await readExpertsManifest();
      assert.deepEqual(experts[0].skills, ["demo-expert-common", "mermaid-render"]);
    });
  });

  it("包缺失 expert.json 时 skills 为空数组", async () => {
    await withPresetFiles({
      "teams/manifest.json": { version: 1, teams: [{ slug: "no-package", name: "无包" }] },
    }, async () => {
      const { teams } = await readTeamsManifest();
      assert.deepEqual(teams[0].skills, []);
    });
  });

  it("expert.json 未声明技能时按包内 .opencode/skills 目录聚合（shoppers-pro 场景）", async () => {
    await withPresetFiles({
      "teams/manifest.json": { version: 1, teams: [{ slug: "shoppers-pro", name: "暗访薄记团" }] },
      "teams/shoppers-pro/expert.json": { slug: "shoppers-pro" },
      "teams/shoppers-pro/.opencode/skills/shoppers-pro/SKILL.md": "---\nname: shoppers-pro\n---\n",
      "teams/shoppers-pro/.opencode/skills/NOTICE.md": "非目录文件忽略",
    }, async () => {
      const { teams } = await readTeamsManifest();
      assert.deepEqual(teams[0].skills, ["shoppers-pro"]);
    });
  });

  it("目录携带与声明并存时合并去重", async () => {
    await withPresetFiles({
      "teams/manifest.json": { version: 1, teams: [{ slug: "demo-team", name: "示例团" }] },
      "teams/demo-team/expert.json": {
        slug: "demo-team",
        common_skills: ["report-render"],
      },
      "teams/demo-team/.opencode/skills/report-render/SKILL.md": "---\nname: report-render\n---\n",
      "teams/demo-team/.opencode/skills/local-render/SKILL.md": "---\nname: local-render\n---\n",
    }, async () => {
      const { teams } = await readTeamsManifest();
      assert.deepEqual([...teams[0].skills].sort(), ["local-render", "report-render"]);
    });
  });
});

describe("readStoreExpertSkillRefs（云端资产统一存储）", () => {
  it("聚合 installed/<slug> 包内 .opencode/skills 目录与 expert.json 声明", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-experts-store-"));
    try {
      const slugDir = path.join(root, "installed", "document-generation-expert");
      await mkdir(path.join(slugDir, ".opencode", "skills", "document-generation-expert-common"), { recursive: true });
      await writeFile(
        path.join(slugDir, ".opencode", "skills", "document-generation-expert-common", "SKILL.md"),
        "---\nname: document-generation-expert-common\n---\n",
      );
      await writeFile(
        path.join(slugDir, "expert.json"),
        JSON.stringify({ slug: "document-generation-expert", common_skills: ["anti-distill"] }),
      );
      const refs = await readStoreExpertSkillRefs(root);
      assert.deepEqual([...refs].sort(), ["anti-distill", "document-generation-expert-common"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("installed 目录缺失或 expertsDir 为空时返回空数组", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-experts-store-"));
    try {
      assert.deepEqual(await readStoreExpertSkillRefs(root), []);
      assert.deepEqual(await readStoreExpertSkillRefs(""), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("slug 传值时只聚合单包（召唤完成后的来源打标）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-experts-store-"));
    try {
      for (const slug of ["document-generation-expert", "deepinsight-expert"]) {
        const slugDir = path.join(root, "installed", slug, ".opencode", "skills", `${slug}-common`);
        await mkdir(slugDir, { recursive: true });
        await writeFile(path.join(slugDir, "SKILL.md"), `---\nname: ${slug}-common\n---\n`);
      }
      // 命中：只返回该包的技能引用。
      assert.deepEqual(
        await readStoreExpertSkillRefs(root, "document-generation-expert"),
        ["document-generation-expert-common"],
      );
      // 未安装的 slug 无命中；路径穿越经 safeSlug 清洗后归一到合法包目录（防穿越行为）。
      assert.deepEqual(await readStoreExpertSkillRefs(root, "missing-expert"), []);
      assert.deepEqual(
        await readStoreExpertSkillRefs(root, "../document-generation-expert"),
        ["document-generation-expert-common"],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
