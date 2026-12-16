import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerConfig } from "./types.js";
import { TokenService } from "./tokens.js";

const tempDirs: string[] = [];
const originalHome = process.env.HOME;
const testHome = await mkdtemp(join(tmpdir(), "openwork-skills-home-"));
process.env.HOME = testHome;
const { mobileworkSkillsDir, syncMobileworkEnabledSkillsOverlay } = await import("@openwork/mobilework-paths");
const { startServer } = await import("./server.js");
const { listSkills, upsertSkill } = await import("./skills.js");
const sharedSkillsDir = mobileworkSkillsDir(testHome);

afterAll(async () => {
  await rm(testHome, { recursive: true, force: true });
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makeServerConfig(workspace: string, dataDir: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "test-token",
    hostToken: "host-token",
    configPath: join(dataDir, "config.json"),
    corsOrigins: [],
    workspaces: [{
      id: "workspace",
      name: "workspace",
      path: workspace,
      preset: "default",
      workspaceType: "local",
    }],
    authorizedRoots: [workspace],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  };
}

describe("shared skills", () => {
  test("returns a retirement error for the former independent auth switch", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-workspace-"));
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-skills-data-"));
    tempDirs.push(workspace, dataDir);
    const config = makeServerConfig(workspace, dataDir);
    const ownerToken = (await new TokenService(config).create("owner")).token;
    const server = await startServer(config) as { port: number; stop: (force?: boolean) => void };
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/skill-auth/skills/cmcc-search/enabled`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      expect(response.status).toBe(410);
      await expect(response.json()).resolves.toMatchObject({ causeCode: "skill_auth_enablement_retired" });
    } finally {
      server.stop(true);
    }
  });

  test("stores CRUD skills in the user directory and excludes legacy and invalid entries", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-workspace-"));
    tempDirs.push(workspace);
    const skillName = `shared-${randomUUID().replaceAll("-", "")}`;
    const invalidSkillName = `invalid-${randomUUID().replaceAll("-", "")}`;

    await mkdir(join(workspace, ".mobile-coder", "skills", "legacy"), { recursive: true });
    await writeFile(
      join(workspace, ".mobile-coder", "skills", "legacy", "SKILL.md"),
      "---\nname: legacy\ndescription: Legacy workspace skill\n---\nlegacy\n",
      "utf8",
    );
    await mkdir(join(sharedSkillsDir, invalidSkillName), { recursive: true });
    await writeFile(
      join(sharedSkillsDir, invalidSkillName, "SKILL.md"),
      `---\nname: ${invalidSkillName}\ndescription: \n---\ninvalid\n`,
      "utf8",
    );

    const created = await upsertSkill(workspace, {
      name: skillName,
      description: "Shared skill",
      content: "shared body\n",
    });

    const expectedPath = join(sharedSkillsDir, skillName, "SKILL.md");
    expect(created).toEqual({ path: expectedPath, action: "added" });
    expect(await readFile(expectedPath, "utf8")).toContain("description: Shared skill");
    await expect(listSkills(workspace, false)).resolves.toEqual([
      expect.objectContaining({ name: skillName, path: expectedPath, scope: "global" }),
    ]);
    await expect(listSkills(workspace, true)).resolves.toEqual([
      expect.objectContaining({ name: skillName, path: expectedPath, scope: "global" }),
    ]);

  });

  test("rejects a different existing skill unless overwrite is explicit", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-workspace-"));
    tempDirs.push(workspace);
    const skillName = `conflict-${randomUUID().replaceAll("-", "")}`;

    await upsertSkill(workspace, { name: skillName, description: "First", content: "first\n" });
    await expect(upsertSkill(workspace, { name: skillName, description: "Second", content: "second\n" })).rejects.toMatchObject({
      status: 409,
      code: "skill_install_conflict",
    });

    await expect(upsertSkill(workspace, { name: skillName, description: "Second", content: "second\n", overwrite: true })).resolves.toEqual({
      path: join(sharedSkillsDir, skillName, "SKILL.md"),
      action: "updated",
    });
    await expect(upsertSkill(workspace, { name: skillName, description: "Second", content: "second\n" })).resolves.toEqual({
      path: join(sharedSkillsDir, skillName, "SKILL.md"),
      action: "updated",
    });
    await expect(readFile(join(sharedSkillsDir, skillName, "SKILL.md"), "utf8")).resolves.toContain("second");
  });
});

describe("分类目录技能：列表与引擎投影同源（2026-09-29 幽灵 id 回归）", () => {
  /** 在给定的**技能目录**（叶子）里写 SKILL.md；分类布局就是多传几层目录。 */
  const writeSkillAt = async (skillDir: string, id: string) => {
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: ${id}\ndescription: ${id} skill\n---\n`,
      "utf8",
    );
  };

  test("两层分类目录里的技能出现在共享池列表里（此前只扫一层）", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-workspace-"));
    tempDirs.push(workspace);
    const nestedId = `nested-${randomUUID().replaceAll("-", "")}`;
    const deepId = `deep-${randomUUID().replaceAll("-", "")}`;
    await writeSkillAt(join(sharedSkillsDir, "office", nestedId), nestedId);
    await writeSkillAt(join(sharedSkillsDir, "a", "b", deepId), deepId);

    const listed = (await listSkills(workspace, false)).map((item) => item.name);
    expect(listed).toContain(nestedId);
    expect(listed).toContain(deepId);
  });

  test("列表给出的 id 全都能被投影（分类/隐藏/临时目录一起验）", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openwork-skills-workspace-"));
    const overlayDir = await mkdtemp(join(tmpdir(), "openwork-skills-overlay-"));
    tempDirs.push(workspace, overlayDir);
    const flatId = `flatscan-${randomUUID().replaceAll("-", "")}`;
    const nestedId = `nestscan-${randomUUID().replaceAll("-", "")}`;
    await writeSkillAt(join(sharedSkillsDir, flatId), flatId);
    await writeSkillAt(join(sharedSkillsDir, "office", nestedId), nestedId);
    // 隐藏目录与安装临时目录：列表与投影都必须忽略。
    await writeSkillAt(join(sharedSkillsDir, ".hidden"), "ghost-hidden");
    await writeSkillAt(join(sharedSkillsDir, ".mobilework-skill-creator.mobilework-ABC", "incoming"), "ghost-incoming");

    const listed = (await listSkills(workspace, false)).map((item) => item.name);
    expect(listed).not.toContain("ghost-hidden");
    expect(listed).not.toContain("ghost-incoming");

    // 不变量：列表认为「已安装」的每个 id，投影都必须能落地 —— 否则又是幽灵 id
    // （publish 的 missing 检查会抛 409，01.08 起把发送挡住）。
    const synced = await syncMobileworkEnabledSkillsOverlay({
      skillsDir: sharedSkillsDir,
      overlayDir,
      enabledIds: listed,
    });
    expect(synced.ok).toBe(true);
    expect([...synced.enabled].sort()).toEqual([...listed].sort());
    expect(synced.enabled).toContain(nestedId);
  });

  test("枚举走共享扫描器，两侧各扫各的实现不许再加回来", async () => {
    const serverSource = await readFile(new URL("./skills.ts", import.meta.url), "utf8");
    expect(serverSource).toContain("listSkillPackages");
    expect(serverSource).not.toContain("Domain/category folder");
    expect(serverSource).not.toContain("readdir(domainDir");

    const pathsSource = await readFile(
      new URL("../../../packages/mobilework-paths/index.mjs", import.meta.url),
      "utf8",
    );
    expect(pathsSource).toContain("export async function listSkillPackages");
    expect(pathsSource).not.toContain("function listSkillPackageIds");
  });
});
