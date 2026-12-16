import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { isMobileworkAuthManagedEnvKey } from "../electron/demo-env.mjs";

import { MAF_CONFIG_KEYS, MAF_RETIRED_CONFIG_KEYS } from "@openwork/maf-shield/host-contract";

const CONTEXT_KEYS = new Set(["MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE"]);
// 云端 MAF 配置（总开关 + MAF_URL + 四类开关）与退役的旧凭据键都不能随包分发；
// 退役键只为清掉旧 `.env` / CI secret 里的残留。
const MAF_ENV_KEYS = new Set([...MAF_CONFIG_KEYS, ...MAF_RETIRED_CONFIG_KEYS]);

// 即使个人覆盖或 CI secret 仍含旧值，也不能把它们带入安装包。
export function sanitizePackagedRuntimeEnv(raw) {
  return raw.split(/(?<=\n)/).filter((line) => {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]?.toUpperCase();
    return !key || CONTEXT_KEYS.has(key)
      || (!isMobileworkAuthManagedEnvKey(key) && !MAF_ENV_KEYS.has(key));
  }).join("");
}

export function assertPackagedRuntimeEnv(desktopRoot) {
  const raw = readFileSync(path.join(desktopRoot, "resources", ".env.demo.local"), "utf8");
  if (sanitizePackagedRuntimeEnv(raw) !== raw) {
    throw new Error("Packaged runtime env contains unexpected Skill inputs; rebuild before packaging");
  }
}

// 清除旧构建留下的两份暂存文件；新构建不复制任何本地 Skill 配置。
export async function prepareSkillConfigResources({ desktopRoot }) {
  const outputDir = path.join(desktopRoot, "resources", "skill-config");
  for (const name of ["uat", "prod"]) {
    rmSync(path.join(outputDir, `skill-packaged-defaults.${name}.bin`), { force: true });
  }
  await assertSkillConfigResources({ desktopRoot });
}

function assertEmptyConfigDirectory(directory) {
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error("Cloud config package must not contain local Skill defaults");
  }
}

export async function assertSkillConfigResources({ desktopRoot }) {
  assertEmptyConfigDirectory(path.join(desktopRoot, "resources", "skill-config"));
}

export async function verifyPackagedSkillConfig(resourcesDir) {
  const raw = readFileSync(path.join(resourcesDir, ".env.demo.local"), "utf8");
  if (sanitizePackagedRuntimeEnv(raw) !== raw) {
    throw new Error("Packaged Skill env contains local managed values");
  }
  assertEmptyConfigDirectory(path.join(resourcesDir, "skill-packaged-defaults"));
  assertEmptyConfigDirectory(path.join(resourcesDir, "skill-config"));
}
