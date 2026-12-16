import fuzzysort from "fuzzysort";
import { t } from "@/i18n";
import type { SlashCommandOption } from "@/app/types";

const SLASH_COMMAND_QUERY_RE = /^\/([A-Za-z0-9_\-\u4e00-\u9fff]*)$/;
const SLASH_COMMAND_INVOCATION_RE = /^\/(压缩|[A-Za-z0-9_-]+)(?:[ \t]+([\s\S]*))?$/;

export const COMPACT_COMMAND_ID = "cmd:compact";
export const COMPACT_COMMAND_NAME = "压缩";

/** 当前仅开放压缩这一项原生指令，入口只在 `/` 菜单。 */
export function compactSlashCommand(): SlashCommandOption {
  return {
    id: COMPACT_COMMAND_ID,
    name: COMPACT_COMMAND_NAME,
    description: t("context_usage.command"),
    source: "command",
  };
}

/** 技能保留原顺序；仅可压缩的会话追加指令，新建任务不开放指令。 */
export function buildSlashMenuItems(
  items: readonly SlashCommandOption[],
  allowContextCompaction = false,
): SlashCommandOption[] {
  const skills = items.filter((item) => item.source !== "command").map((item): SlashCommandOption => ({ ...item, source: "skill" }));
  return allowContextCompaction ? [...skills, compactSlashCommand()] : skills;
}

export type SlashMenuSource = "skill" | "command";
export type SlashMenuGroup = {
  source: SlashMenuSource;
  label: string;
  items: SlashCommandOption[];
  startIndex: number;
};

/** 搜索后仍按技能、指令分组；键盘导航与可见行共用分组后的索引。 */
export function groupSlashMenuItems(items: readonly SlashCommandOption[]): SlashMenuGroup[] {
  const skills = items.filter((item) => item.source === "skill");
  const commands = items.filter((item) => item.source === "command");
  const groups: SlashMenuGroup[] = [
    { source: "skill", label: t("composer.slash_skills", { count: skills.length }), items: skills, startIndex: 0 },
    { source: "command", label: t("composer.slash_commands", { count: commands.length }), items: commands, startIndex: skills.length },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** 分组只决定展示位置，默认选中项保持名称精确命中优先，其次按搜索相关性。 */
export function searchSlashMenuItems(items: readonly SlashCommandOption[], query: string) {
  const matches = query
    ? fuzzysort.go(query, items, { keys: ["name", "displayName", "description"], limit: 20 }).map((entry) => entry.obj)
    : [...items];
  const exactCommand = query
    ? items.find((item) => item.source === "command" &&
      (item.name === query || (isCompactCommand(query) && isCompactCommand(item.name))))
    : undefined;
  // 兼容英文压缩别名；仅能选中当前场景实际开放的指令。
  if (exactCommand && !matches.some((item) => item.id === exactCommand.id)) matches.unshift(exactCommand);
  const preferred = exactCommand ??
    (query ? matches.find((item) => item.name === query || item.displayName === query) : undefined) ??
    matches[0];
  const groups = groupSlashMenuItems(matches);
  const groupedItems = groups.flatMap((group) => group.items);
  return {
    groups,
    items: groupedItems,
    defaultIndex: Math.max(0, groupedItems.findIndex((item) => item.id === preferred?.id)),
  };
}

/** 菜单选择或手动输入空格完成指令；搜索中的 `/压缩` 不锁定输入。 */
export function isCompactCommandSelected(value: string): boolean {
  const command = parseSlashCommandInvocation(value);
  return value.startsWith("/") && isCompactCommand(command?.name) && !command?.arguments.trim() && /[ \t]$/.test(value);
}

export function slashMenuSelectionDraft(item: SlashCommandOption): string {
  return item.source === "skill" ? `[skill ${item.name}] ` : `/${item.name} `;
}

export function getSlashCommandQuery(value: string) {
  const match = value.match(SLASH_COMMAND_QUERY_RE);
  return match ? match[1] : null;
}

export function parseSlashCommandInvocation(value: string) {
  const match = value.trim().match(SLASH_COMMAND_INVOCATION_RE);
  if (!match) return null;
  const name = match[1];
  if (!name) return null;
  return { name, arguments: match[2] ?? "" };
}

/**
 * 该斜杠候选当前是否不可选：**未生效的技能**不可选（选进去只会得到一个发不出去的引用，
 * 见 shared/pending-config-selectable.ts）。原生命令不受影响。
 */
export function isSlashMenuItemBlocked(
  item: Pick<SlashCommandOption, "source" | "name">,
  pendingSkillNames?: ReadonlySet<string>,
): boolean {
  return item.source === "skill" && pendingSkillNames?.has(item.name) === true;
}

export function isCompactCommand(name: string | undefined): boolean {
  return name === "压缩" || name === "compact";
}
