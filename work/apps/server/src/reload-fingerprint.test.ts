import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mobileworkSkillsDir } from "@openwork/mobilework-paths";

import { computeReloadFingerprint, shouldSkipDir } from "./reload-fingerprint.js";

async function withHome(fn: (home: string) => Promise<void>) {
  const originalHome = process.env.HOME;
  const home = await mkdtemp(join(tmpdir(), "openwork-reload-fingerprint-home-"));
  process.env.HOME = home;
  try {
    await fn(home);
  } finally {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    await rm(home, { recursive: true, force: true });
  }
}

async function withWorkspace(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-reload-fingerprint-workspace-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("skills fingerprint includes shared skill resources and ignores workspace skills", async () => {
  await withHome(async () => {
    await withWorkspace(async (workspace) => {
      const sharedSkillPath = join(mobileworkSkillsDir(process.env.HOME), "shared", "SKILL.md");
      const sharedResourcePath = join(mobileworkSkillsDir(process.env.HOME), "shared", "reference.txt");
      const legacySkillPath = join(workspace, ".mobile-coder", "skills", "legacy", "SKILL.md");
      await mkdir(join(mobileworkSkillsDir(process.env.HOME), "shared"), { recursive: true });
      await mkdir(join(workspace, ".mobile-coder", "skills", "legacy"), { recursive: true });
      await writeFile(sharedSkillPath, "# Shared\n", "utf8");
      await writeFile(sharedResourcePath, "first\n", "utf8");
      await writeFile(legacySkillPath, "# Legacy\n", "utf8");

      const initial = await computeReloadFingerprint(workspace, "skills");
      await writeFile(legacySkillPath, "# Changed legacy\n", "utf8");
      expect(await computeReloadFingerprint(workspace, "skills")).toBe(initial);

      await writeFile(sharedResourcePath, "second\n", "utf8");
      expect(await computeReloadFingerprint(workspace, "skills")).not.toBe(initial);
    });
  });
});

test("skills fingerprint resolves the shared directory from the current HOME", async () => {
  await withWorkspace(async (workspace) => {
    await withHome(async (firstHome) => {
      const firstSkillPath = join(mobileworkSkillsDir(firstHome), "shared", "SKILL.md");
      await mkdir(join(mobileworkSkillsDir(firstHome), "shared"), { recursive: true });
      await writeFile(firstSkillPath, "# First home\n", "utf8");
      const firstFingerprint = await computeReloadFingerprint(workspace, "skills");

      await withHome(async (secondHome) => {
        const secondSkillPath = join(mobileworkSkillsDir(secondHome), "shared", "SKILL.md");
        await mkdir(join(mobileworkSkillsDir(secondHome), "shared"), { recursive: true });
        await writeFile(secondSkillPath, "# Second home\n", "utf8");
        const secondFingerprint = await computeReloadFingerprint(workspace, "skills");
        expect(secondFingerprint).not.toBe(firstFingerprint);

        await writeFile(firstSkillPath, "# Changed first home\n", "utf8");
        expect(await computeReloadFingerprint(workspace, "skills")).toBe(secondFingerprint);
      });
    });
  });
});

test("skills 指纹跳过池内点目录（安装暂存与历史残件）", async () => {
  await withHome(async home => {
    await withWorkspace(async workspace => {
      const pool = mobileworkSkillsDir(home);
      await mkdir(join(pool, "shared"), { recursive: true });
      await writeFile(join(pool, "shared", "SKILL.md"), "# Shared\n", "utf8");
      const initial = await computeReloadFingerprint(workspace, "skills");

      // 池内出现安装半成品：旧实现会把它读进 hash 并触发整池重读。
      const staging = join(pool, ".shared.mobilework-abc123", "incoming");
      await mkdir(staging, { recursive: true });
      await writeFile(join(staging, "SKILL.md"), "# Half installed\n", "utf8");

      expect(await computeReloadFingerprint(workspace, "skills")).toBe(initial);
    });
  });
});

test("shouldSkipDir 跳过点目录与 node_modules", () => {
  expect(shouldSkipDir(".git")).toBe(true);
  expect(shouldSkipDir(".shared.mobilework-abc123")).toBe(true);
  expect(shouldSkipDir("node_modules")).toBe(true);
  expect(shouldSkipDir("  ")).toBe(true);
  expect(shouldSkipDir("shared")).toBe(false);
});

test("全局专家与配置写入使工作区指纹变化", async () => {
  const originalConfig = process.env.MOBILE_CODER_CONFIG_DIR;
  await withWorkspace(async workspace => {
    const globalConfig = join(workspace, "global-config");
    process.env.MOBILE_CODER_CONFIG_DIR = globalConfig;
    try {
      const beforeAgents = await computeReloadFingerprint(workspace, "agents");
      await mkdir(join(globalConfig, "agents"), { recursive: true });
      await writeFile(join(globalConfig, "agents", "expert.md"), "# Expert");
      expect(await computeReloadFingerprint(workspace, "agents")).not.toBe(beforeAgents);
      const beforeConfig = await computeReloadFingerprint(workspace, "config");
      await writeFile(join(globalConfig, "opencode.jsonc"), '{"default_agent":"expert"}');
      expect(await computeReloadFingerprint(workspace, "config")).not.toBe(beforeConfig);
    } finally {
      if (originalConfig === undefined) delete process.env.MOBILE_CODER_CONFIG_DIR;
      else process.env.MOBILE_CODER_CONFIG_DIR = originalConfig;
    }
  });
});
