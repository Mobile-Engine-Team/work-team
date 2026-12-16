import { serverEnvironment, withServerFiles } from "./server-file-scope.js";
import { findSkillEntry } from "@openwork/mobilework-paths/skill-entry";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { listSkillPackages, mobileworkSkillsDir } from "@openwork/mobilework-paths";

import type { SkillItem } from "./types.js";
import { parseFrontmatter, buildFrontmatter } from "./frontmatter.js";
import { exists } from "./utils.js";
import { validateDescription, validateSkillName } from "./validators.js";
import { ApiError } from "./errors.js";
import { projectSkillsDir } from "./workspace-files.js";

const extractTriggerFromBody = (body: string) => {
  const lines = body.split(/\r?\n/);
  let inWhenSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^#{1,6}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,6}\s+/, "").trim();
      inWhenSection = /^when to use$/i.test(heading);
      continue;
    }

    if (!inWhenSection) continue;

    const cleaned = trimmed
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();

    if (cleaned) return cleaned;
  }

  return "";
};

export function sharedSkillsDir(): string {
  return mobileworkSkillsDir(undefined, serverEnvironment());
}

async function parseSkillEntry(
  skillDirectory: string,
  entryName: string,
  scope: "project" | "global",
): Promise<SkillItem | null> {
  try {
    const skillPath = await findSkillEntry(skillDirectory) ?? join(skillDirectory, "SKILL.md");
    const content = await readFile(skillPath, "utf8");
    const { data, body } = parseFrontmatter(content);
    const name = typeof data.name === "string" ? data.name : entryName;
    const description = typeof data.description === "string" ? data.description : "";
    const trigger =
      typeof data.trigger === "string"
        ? data.trigger
        : typeof data.when === "string"
          ? data.when
          : extractTriggerFromBody(body);
    validateSkillName(name);
    validateDescription(description);
    if (name !== entryName) {
      console.warn(
        `[skills] dropping ${skillPath}: frontmatter name "${name}" does not match directory "${entryName}"`,
      );
      return null;
    }
    return {
      name,
      description,
      path: skillPath,
      scope,
      trigger: trigger.trim() || undefined,
    };
  } catch (error) {
    // 不合规条目不能中断整个列表，但必须留痕——静默丢弃曾让「上传技能后
    // 列表刷不出来」完全无法定位（见 desktop 预检对齐的 fix record）。
    console.warn(
      `[skills] dropping ${skillDirectory}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function listSkillsInDir(dir: string, scope: "project" | "global"): Promise<SkillItem[]> {
  // 枚举交给共享扫描器：任意深度、与引擎的发现语义和 skills-enabled 投影同一份布局事实。
  // 此前这里自己往下扫一层、而门禁（listSkillPackageIds）只认顶层，正是
  // 「<池>/<分类>/<技能> 变成幽灵 id → 01.08 起发送被 409 挡住」的根因；
  // 两侧各扫各的实现禁止再加回来（守卫见 skills.test.ts）。
  const packages = await listSkillPackages(dir);
  const items: SkillItem[] = [];
  for (const pkg of packages) {
    const item = await parseSkillEntry(pkg.dir, pkg.id, scope);
    if (item) items.push(item);
  }
  return items;
}

function uniqueSkills(items: SkillItem[]): SkillItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.name)) return false;
    seen.add(item.name);
    return true;
  });
}

export async function listSkills(_workspaceRoot: string, _includeGlobal: boolean): Promise<SkillItem[]> {
  return uniqueSkills(await listSkillsInDir(sharedSkillsDir(), "global"));
}

export async function listWorkspaceSkills(workspaceRoot: string): Promise<SkillItem[]> {
  return uniqueSkills(await listSkillsInDir(projectSkillsDir(workspaceRoot), "project"));
}

export type UpsertSkillPayload = {
  name: string;
  content: string;
  description?: string;
  overwrite?: boolean;
};

export function buildSkillContent(payload: UpsertSkillPayload): { name: string; content: string } {
  const name = payload.name.trim();
  validateSkillName(name);
  if (!payload.content) {
    throw new ApiError(400, "invalid_skill_content", "Skill content is required");
  }

  let content = payload.content;
  const { data, body } = parseFrontmatter(payload.content);
  if (Object.keys(data).length > 0) {
    const frontmatterName = typeof data.name === "string" ? data.name : "";
    const frontmatterDescription = typeof data.description === "string" ? data.description : "";
    if (frontmatterName && frontmatterName !== name) {
      throw new ApiError(400, "invalid_skill_name", "Skill frontmatter name must match payload name");
    }
    validateDescription(frontmatterDescription || payload.description);
    const nextDescription = frontmatterDescription || payload.description || "";
    const frontmatter = buildFrontmatter({
      ...data,
      name,
      description: nextDescription,
    });
    content = frontmatter + body.replace(/^\n/, "");
  } else {
    validateDescription(payload.description);
    const frontmatter = buildFrontmatter({ name, description: payload.description });
    content = frontmatter + payload.content.replace(/^\n/, "");
  }

  return {
    name,
    content: content.endsWith("\n") ? content : content + "\n",
  };
}

export async function upsertSkill(
  workspaceRoot: string,
  payload: UpsertSkillPayload,
): Promise<{ path: string; action: "added" | "updated" }> {
  const skill = buildSkillContent(payload);

  const baseDir = sharedSkillsDir();
  const skillDir = join(baseDir, skill.name);
  const skillPath = join(skillDir, "SKILL.md");
  return withServerFiles(async () => {
  const existed = await exists(skillPath);
  if (existed) {
    const existing = await readFile(skillPath, "utf8");
    if (existing !== skill.content && !payload.overwrite) {
      throw new ApiError(409, "skill_install_conflict", `A different skill is already installed: ${skill.name}`);
    }
    if (existing === skill.content) {
      return { path: skillPath, action: "updated" };
    }
  }
  await mkdir(skillDir, { recursive: true });
  await writeFile(skillPath, skill.content, "utf8");
  return { path: skillPath, action: existed ? "updated" : "added" };
  });
}
