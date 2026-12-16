export const SKILL_ENTRY_NAME: "SKILL.md";
export function skillEntryName(names: readonly string[]): string | null;
export function findSkillEntry(directory: string): Promise<string | null>;
export function normalizeSkillEntry(directory: string): Promise<string>;
