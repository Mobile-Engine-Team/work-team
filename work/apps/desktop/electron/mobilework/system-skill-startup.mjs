import { ensureExpertManagerSkill, installSkillPackage, migrateMobileWorkSkillCreatorAtStartup } from "./engine.mjs";
import { migrateMobileWorkSkillCreatorRegistries } from "./mobilework-skill-creator-registry-migration.mjs";
import { skillPackageDir } from "./presets.mjs";
import { RETIRED_MOBILEWORK_SKILL_IDS } from "@openwork/mobilework-paths";
import { REQUIRED_SYSTEM_SKILL_IDS } from "./system-skill-policy.mjs";

/**
 * 默认安装器：把带内置包的必装系统技能同步到用户技能目录。这些技能对用户
 * 管理界面隐藏（见 system-skill-policy.mjs），内置包即权威内容：逐字节一致
 * 时 skip（幂等无操作），内容漂移（应用升级更新包内容等）时原子替换——与
 * expert-manager 包内技能同一语义（engine.mjs），确保老安装能拿到新版知识。
 * 无内置包的（如仅由 server 插件提供能力的伪技能）保持 package-missing 语义，
 * 不视为错误。
 * @param {string} id
 * @param {string} projectDir
 * @returns {Promise<{ ok: boolean; id?: string; action?: string; errorCode?: string; error?: string }>}
 */
export async function ensureBundledSystemSkill(id, projectDir) {
  if (!skillPackageDir(id)) {
    return {
      ok: false,
      id,
      errorCode: "package-missing",
      error: `未找到系统技能内置包：${id}`,
    };
  }
  return /** @type {Promise<{ ok: boolean; id?: string; action?: string; errorCode?: string; error?: string }>} */ (
    installSkillPackage(projectDir, id, { overwrite: true })
  );
}

async function migrateAccountMobileWorkSkillCreatorRegistries() {
  const { configDir } = await import("./store.mjs");
  return migrateMobileWorkSkillCreatorRegistries(configDir());
}

export async function removeRetiredSystemSkills(removeSkill) {
  const skills = [];
  for (const id of RETIRED_MOBILEWORK_SKILL_IDS) {
    try {
      const result = await removeSkill(id);
      skills.push({ ...result, id });
    } catch (error) {
      skills.push({
        ok: false,
        id,
        errorCode: "remove-failed",
        error: error instanceof Error ? error.message : "已退役技能清理失败。",
      });
    }
  }
  return { ok: skills.every((result) => result.ok), skills };
}

export async function ensureRequiredSystemSkills(options = {}) {
  const retiredSkills = options.removeRetiredSkill
    ? await removeRetiredSystemSkills(options.removeRetiredSkill)
    : { ok: true, skills: [] };
  const migrateMobileWorkSkillCreator = options.migrateMobileWorkSkillCreator ?? migrateMobileWorkSkillCreatorAtStartup;
  let mobileWorkSkillCreatorMigration;
  try {
    mobileWorkSkillCreatorMigration = await migrateMobileWorkSkillCreator();
  } catch (error) {
    mobileWorkSkillCreatorMigration = {
      ok: false,
      state: "migration-failed",
      action: "migration-failed",
      error: error instanceof Error ? error.message : "MobileWork 技能创建器迁移失败。",
    };
  }
  let mobileWorkSkillCreatorRegistries = {
    ok: true,
    migrated: 0,
    accounts: [],
    skipped: true,
  };
  const canonicalReady = mobileWorkSkillCreatorMigration.ok && [
    "unchanged",
    "canonical-preferred",
    "installed-canonical",
  ].includes(mobileWorkSkillCreatorMigration.action);
  if (canonicalReady) {
    try {
      mobileWorkSkillCreatorRegistries = await (
        options.migrateMobileWorkSkillCreatorRegistries
        ?? migrateAccountMobileWorkSkillCreatorRegistries
      )();
    } catch (error) {
      mobileWorkSkillCreatorRegistries = {
        ok: false,
        migrated: 0,
        accounts: [],
        skipped: false,
        error: error instanceof Error ? error.message : "账号技能 registry 迁移失败。",
      };
    }
  }
  // MobileWork 专家管理器启动兜底：与技能创建器启动迁移同语义（缺失→安装、
  // 逐字节对齐→skip、漂移→替换回 bundled 预置），保证全新机器首启后引擎与
  // 首页快捷入口即可见（engineStart 前被 await，见 main.mjs 启动链）。
  // fail-open：失败记入结果，不阻断启动；使用入口的按需 ensure
  // （engine:ensureExpertManagerSkill）仍是兜底路径，防御层不减。
  let mobileWorkExpertManagerEnsure;
  try {
    mobileWorkExpertManagerEnsure = await (
      options.ensureMobileWorkExpertManager ?? ensureExpertManagerSkill
    )();
  } catch (error) {
    mobileWorkExpertManagerEnsure = {
      ok: false,
      id: "mobilework-expert-manager",
      errorCode: "ensure-failed",
      error: error instanceof Error ? error.message : "MobileWork 专家管理器启动兜底失败。",
    };
  }
  const ensureSkill = options.ensureSkill ?? (async (id) => ({
    ok: false,
    id,
    errorCode: "package-missing",
    error: `未配置系统技能安装器：${id}`,
  }));
  const skills = [];
  const requiredSkillIds = options.requiredSkillIds ?? REQUIRED_SYSTEM_SKILL_IDS;
  for (const id of requiredSkillIds) {
    try {
      skills.push(await ensureSkill(id));
    } catch (error) {
      skills.push({
        ok: false,
        id,
        errorCode: "copy-failed",
        error: error instanceof Error ? error.message : "系统技能安装失败。",
      });
    }
  }
  return {
    ok: skills.every((result) => result.ok),
    skills,
    retiredSkills,
    mobileWorkSkillCreatorMigration,
    mobileWorkSkillCreatorRegistries,
    mobileWorkExpertManagerEnsure,
  };
}

/** Run bundled-skill migrations and ensure any explicitly required system skills. */
export async function bootRuntimeWithRequiredSystemSkills(bootRuntime, options = {}) {
  const requiredSystemSkills = await (options.ensureRequiredSystemSkills ?? ensureRequiredSystemSkills)();
  const runtime = await bootRuntime();
  return { ...runtime, requiredSystemSkills };
}
