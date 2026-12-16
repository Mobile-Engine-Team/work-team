import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const SKILL_ENTRY_NAME = "SKILL.md";

/** 按真实目录项识别入口，消除文件系统大小写规则造成的平台差异。 */
export function skillEntryName(names) {
  const entries = names.filter(name => name.toLowerCase() === SKILL_ENTRY_NAME.toLowerCase());
  if (entries.length > 1) throw new Error("技能包含多个仅大小写不同的入口文件，请保留一个 SKILL.md。");
  return entries[0] ?? null;
}

export async function findSkillEntry(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const name = skillEntryName(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  return name === null ? null : join(directory, name);
}

/** 只在安装暂存区或已有安装的规范化事务中使用；调用方拥有该目录。 */
export async function normalizeSkillEntry(directory) {
  const source = await findSkillEntry(directory);
  const target = join(directory, SKILL_ENTRY_NAME);
  if (source === null) throw new Error("技能文件夹中缺少必需的 SKILL.md 文件。");
  if (source !== target) {
    const temporary = join(directory, `.skill-entry-${randomUUID()}`);
    await rename(source, temporary);
    try { await rename(temporary, target); }
    catch (error) { await rename(temporary, source); throw error; }
  }
  return target;
}
