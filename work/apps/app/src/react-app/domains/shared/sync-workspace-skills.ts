import type { SkillPreset } from "./builtin-presets";
import {
  engineCreateSkill,
  engineInstallSkillPackage,
  engineUpdateSkillMetadata,
  engineWriteSkillFile,
  type EngineSkillWriteOptions,
  type EngineSkillInput,
} from "../auth/mobilework-client";
import { isSkillEnabled, type SkillOverrides } from "./skill-enablement";

export type SkillInstallEntry = SkillPreset & { content?: string; packaged?: boolean; icon?: string };
export { isSkillEnabled, type SkillOverrides };

type EngineSkillResult = { ok: boolean; id?: string; errorCode?: string; error?: string };

export type SkillEngineClient = {
  createSkill: (
    projectDir: string,
    skill: EngineSkillInput,
    options?: EngineSkillWriteOptions,
  ) => Promise<EngineSkillResult>;
  installSkillPackage: (
    projectDir: string,
    id: string,
    options?: EngineSkillWriteOptions,
  ) => Promise<EngineSkillResult>;
  writeSkillFile: (
    projectDir: string,
    id: string,
    content: string,
    options?: EngineSkillWriteOptions,
  ) => Promise<EngineSkillResult>;
  updateSkillMetadata: (
    projectDir: string,
    skill: EngineSkillInput,
    options?: EngineSkillWriteOptions,
  ) => Promise<EngineSkillResult>;
};

const defaultSkillEngineClient: SkillEngineClient = {
  createSkill: engineCreateSkill,
  installSkillPackage: engineInstallSkillPackage,
  writeSkillFile: engineWriteSkillFile,
  updateSkillMetadata: engineUpdateSkillMetadata,
};

function engineSkillId(result: EngineSkillResult, fallbackId: string): string {
  if (!result.ok) {
    throw new Error(result.error || "Skill install failed");
  }
  return result.id ?? fallbackId;
}

/** Install a skill into the workspace engine; returns the on-disk skill id. */
export async function installSkillToEngine(
  skill: SkillInstallEntry,
  workspaceRoot: string,
  options?: EngineSkillWriteOptions,
): Promise<string> {
  return installSkillToEngineWithClient(skill, workspaceRoot, defaultSkillEngineClient, options);
}

/**
 * Edit an installed skill's metadata in place: patch the existing SKILL.md's
 * frontmatter (description; allowed-tools only when that line already exists)
 * while keeping the body and every other frontmatter key verbatim. Falls back
 * to a full template install only when the file is missing on disk.
 */
export async function updateSkillMetadataToEngine(
  skill: SkillInstallEntry,
  workspaceRoot: string,
  options?: EngineSkillWriteOptions,
): Promise<void> {
  return updateSkillMetadataToEngineWithClient(skill, workspaceRoot, defaultSkillEngineClient, options);
}

export async function updateSkillMetadataToEngineWithClient(
  skill: SkillInstallEntry,
  workspaceRoot: string,
  client: SkillEngineClient,
  options?: EngineSkillWriteOptions,
): Promise<void> {
  const result = await client.updateSkillMetadata(workspaceRoot, {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    allowedTools: skill.allowedTools,
  }, options);
  if (result.ok) return;
  if (result.errorCode !== "skill_not_found") {
    throw new Error(result.error || "Skill update failed");
  }
  await installSkillToEngineWithClient(skill, workspaceRoot, client, options);
}

export async function installSkillToEngineWithClient(
  skill: SkillInstallEntry,
  workspaceRoot: string,
  client: SkillEngineClient,
  options?: EngineSkillWriteOptions,
): Promise<string> {
  if (skill.packaged) {
    const res = await client.installSkillPackage(workspaceRoot, skill.id);
    return engineSkillId(res, skill.id);
  }
  if (skill.content) {
    const res = await client.writeSkillFile(workspaceRoot, skill.id, skill.content);
    return engineSkillId(res, skill.id);
  }
  const res = await client.createSkill(workspaceRoot, {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    allowedTools: skill.allowedTools,
  }, options);
  return engineSkillId(res, skill.id);
}

/**
 * Compatibility shim for callers migrating to account-level reconciliation.
 * Skills are no longer copied into a workspace.
 */
export async function syncEnabledSkillsToWorkspace(_options: {
  accountId: string;
  workspaceRoot: string;
}): Promise<boolean> {
  return false;
}
