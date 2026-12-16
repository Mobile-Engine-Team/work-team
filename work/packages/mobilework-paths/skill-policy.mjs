import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { mobileworkSkillsEnabledDir, mobileworkRetiredSkillExclusions } from "./index.mjs";

/** A derived runtime projection, never a second editable skill registry. */
export function mobileworkSkillPolicyPath(env = process.env) {
  return env.MOBILEWORK_SKILL_POLICY_PATH?.trim()
    ? resolve(env.MOBILEWORK_SKILL_POLICY_PATH)
    : join(dirname(mobileworkSkillsEnabledDir(undefined, env)), "skill-policy.json");
}

export function createSkillSnapshot(enabled) {
  const entries = Object.entries(enabled).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [id, value] of entries) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) || typeof value !== "boolean") {
      throw new Error("Invalid managed skill policy");
    }
  }
  const normalized = Object.fromEntries(entries);
  return {
    revision: createHash("sha256").update(JSON.stringify(normalized)).digest("hex"),
    enabled: normalized,
  };
}

/**
 * 已保存但尚未生效的技能 id —— 「未生效」的唯一判据。
 *
 * 基线是**引擎可见的覆盖层目录**（`skills-enabled` 的实际内容），不是 `published` 快照：
 * 覆盖层是引擎真正读到的集合，目录被外部删除、发布被跳过等情况下快照会说谎（实测出现过
 * 「desired==published 但覆盖层缺一项」——策略说已生效、引擎其实看不到）。以覆盖层为准后，
 * 「已保存但引擎还看不到/还看得到」都能如实报出。
 */
export function listPendingSkillIds(desired, overlay) {
  if (!desired) return [];
  const present = new Set(overlay.present);
  const ready = new Set(overlay.ready);
  return Object.entries(desired.enabled)
    .filter(([id, enabled]) => enabled ? !ready.has(id) : present.has(id))
    .map(([id]) => id)
    .sort();
}

function parseSnapshot(value) {
  if (!value || typeof value !== "object" || !value.enabled || typeof value.enabled !== "object" || Array.isArray(value.enabled)) {
    throw new Error("Invalid managed skill snapshot");
  }
  const snapshot = createSkillSnapshot(value.enabled);
  if (value.revision !== snapshot.revision) throw new Error("Managed skill policy revision mismatch");
  return snapshot;
}

export async function readSkillPolicy(file = mobileworkSkillPolicyPath()) {
  let content;
  try { content = await readFile(file, "utf8"); }
  catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const value = JSON.parse(content);
  if (value?.version !== 1) throw new Error("Unsupported managed skill policy version");
  return {
    version: 1,
    desired: parseSnapshot(value.desired),
    published: value.published === null ? null : parseSnapshot(value.published),
  };
}

export async function writeSkillPolicy(value, file = mobileworkSkillPolicyPath()) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch((error) => { if (error?.code !== "ENOENT") throw error; });
  }
}

/** 请求级投影直接读取已提交策略，不持有实例级启停快照。 */
export async function readPublishedSkillSnapshot(file = mobileworkSkillPolicyPath()) {
  return (await readSkillPolicy(file))?.published ?? null;
}

export function skillPolicyPermissions(snapshot) {
  return {
    ...Object.fromEntries(Object.entries(snapshot?.enabled ?? {}).map(([id, enabled]) => [id, enabled ? "allow" : "deny"])),
    ...Object.fromEntries(mobileworkRetiredSkillExclusions().map(id => [id, "deny"])),
  };
}
