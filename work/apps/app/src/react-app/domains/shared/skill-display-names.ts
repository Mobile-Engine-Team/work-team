import type { SkillCard } from "@/app/types";
import { readScoped, listPresets } from "../auth/mobilework-client";
import { MOBILEWORK_EXPERT_MANAGER_SKILL_ID } from "../experts/expert-manager-handoff";
import { BUILTIN_SKILLS, type SkillPreset } from "./builtin-presets";
import { filterInstalledTabSkills } from "./installed-skill-filter";
import { isSkillInvokeEnabled, type SkillOverrides } from "./skill-enablement";
import {
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
  MOBILEWORK_KNOWLEDGE_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
  canonicalSkillId,
} from "./skill-id-aliases";
import { loadBundledExpertSkillIds } from "./skill-origin-marking";

const REGISTRY_PATH = "skills/registry.json";

/** 首页任务输入框技能选择面板「内置技能档」的固定展示顺序。 */
export const PICKER_BUILTIN_SYSTEM_SKILL_IDS: readonly string[] = [
  MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
  MOBILEWORK_SKILL_CREATOR_SKILL_ID,
  MOBILEWORK_KNOWLEDGE_SKILL_ID,
];

export type SkillDisplayMetadataSource = Pick<SkillPreset, "id" | "name"> & {
  icon?: string;
  iconDownloadUrl?: string;
};

export type SkillDisplayMetadata = {
  displayName: string;
  displayIcon?: string;
  iconDownloadUrl?: string;
};

export type ExpertSkillDisplayState = {
  metadataByName: ReadonlyMap<string, SkillDisplayMetadata>;
  overrides: SkillOverrides;
  /** manifest 预设技能 id 集合（canonical）；选择器据此收起预置技能。 */
  presetSkillIds: ReadonlySet<string>;
  /** 内置专家/专家团/云端包携带的技能 id 集合（canonical）；选择器据此收起随包技能。 */
  bundledExpertSkillIds: ReadonlySet<string>;
};

export type ExpertSkillDisplaySources = {
  listPresets: () => Promise<{ skills: readonly SkillDisplayMetadataSource[] }>;
  readOverrides: (accountId: string) => Promise<SkillOverrides>;
};

const DEFAULT_EXPERT_SKILL_DISPLAY_SOURCES: ExpertSkillDisplaySources = {
  listPresets,
  readOverrides: (accountId) => readScoped<SkillOverrides>(accountId, REGISTRY_PATH, {}),
};

function customSkillDisplaySource(skill: SkillPreset): SkillDisplayMetadataSource {
  const record = skill as SkillPreset & { icon?: unknown; iconDownloadUrl?: unknown };
  const icon = typeof record.icon === "string" ? record.icon.trim() : "";
  const iconDownloadUrl = typeof record.iconDownloadUrl === "string" ? record.iconDownloadUrl.trim() : "";
  return {
    id: skill.id,
    name: skill.name,
    ...(icon ? { icon } : {}),
    ...(iconDownloadUrl ? { iconDownloadUrl } : {}),
  };
}

export function buildSkillDisplayMetadataMap(skills: SkillDisplayMetadataSource[]): Map<string, SkillDisplayMetadata> {
  const map = new Map<string, SkillDisplayMetadata>();
  for (const skill of skills) {
    const id = skill.id.trim();
    const name = skill.name.trim();
    if (!id || !name) continue;
    const icon = skill.icon?.trim();
    const iconDownloadUrl = skill.iconDownloadUrl?.trim();
    const entry: SkillDisplayMetadata = {
      displayName: name,
      ...(icon ? { displayIcon: icon } : {}),
      ...(iconDownloadUrl ? { iconDownloadUrl } : {}),
    };
    map.set(id, entry);
    // 引擎 listSkills 以目录名（通常=id）作 name；兼容 name≠id 时也能命中。
    if (!map.has(name)) map.set(name, entry);
  }
  return map;
}

function buildExpertSkillDisplayState(
  presetSkills: readonly SkillDisplayMetadataSource[],
  overrides: SkillOverrides,
  bundledExpertSkillIds: ReadonlySet<string>,
): ExpertSkillDisplayState {
  const customSkills = Object.values(overrides)
    .map((entry) => entry?.custom)
    .filter((skill): skill is SkillPreset => Boolean(skill));

  return {
    metadataByName: buildSkillDisplayMetadataMap([
      // Reconciled registry entries are fallbacks; packaged presets own canonical display metadata.
      ...customSkills.map(customSkillDisplaySource),
      ...BUILTIN_SKILLS,
      ...presetSkills,
    ]),
    overrides,
    presetSkillIds: new Set(
      presetSkills.map((skill) => canonicalSkillId(skill.id)).filter(Boolean),
    ),
    bundledExpertSkillIds,
  };
}

export async function readExpertSkillDisplayState(
  accountId: string,
  sources: ExpertSkillDisplaySources = DEFAULT_EXPERT_SKILL_DISPLAY_SOURCES,
): Promise<ExpertSkillDisplayState> {
  const [presetSkills, overrides, bundledExpertSkillIds] = await Promise.all([
    sources.listPresets().then((presets) => presets.skills).catch(() => []),
    sources.readOverrides(accountId).catch(() => ({})),
    loadBundledExpertSkillIds(),
  ]);
  return buildExpertSkillDisplayState(presetSkills, overrides, bundledExpertSkillIds);
}

export async function readExpertSkillDisplayMetadataMap(accountId: string): Promise<ReadonlyMap<string, SkillDisplayMetadata>> {
  return (await readExpertSkillDisplayState(accountId)).metadataByName;
}

export async function readSkillRegistryOverrides(accountId: string): Promise<SkillOverrides> {
  return DEFAULT_EXPERT_SKILL_DISPLAY_SOURCES.readOverrides(accountId).catch(() => ({}));
}

export function applyExpertSkillDisplayMetadata(skills: SkillCard[], metadataByName: ReadonlyMap<string, SkillDisplayMetadata>): SkillCard[] {
  return skills.map((skill) => {
    const meta = metadataByName.get(skill.name);
    return {
      ...skill,
      displayName: meta?.displayName ?? skill.displayName,
      displayIcon: meta?.displayIcon ?? skill.displayIcon,
      iconDownloadUrl: meta?.iconDownloadUrl ?? skill.iconDownloadUrl,
    };
  });
}

export function buildSkillDisplayNameRecord(
  skills: readonly Pick<SkillCard, "name" | "displayName">[],
): Readonly<Record<string, string>> {
  const displayNames: Record<string, string> = {};
  for (const skill of skills) {
    const name = skill.name.trim();
    const displayName = skill.displayName?.trim();
    if (name && displayName) displayNames[name] = displayName;
  }
  return displayNames;
}

export function buildSkillDisplayNameRecordFromMetadata(
  metadataByName: ReadonlyMap<string, SkillDisplayMetadata>,
): Readonly<Record<string, string>> {
  const displayNames: Record<string, string> = {};
  for (const [name, metadata] of metadataByName) {
    const normalizedName = name.trim();
    const displayName = metadata.displayName.trim();
    if (normalizedName && displayName) displayNames[normalizedName] = displayName;
  }
  return displayNames;
}

export function resolveSkillDisplayName(
  name: string,
  displayNames: Readonly<Record<string, string>>,
): string {
  return displayNames[name]?.trim() || name;
}

export type SessionSkillDisplayState = {
  skills: SkillCard[];
  displayNames: Readonly<Record<string, string>>;
  /**
   * 首页任务输入框技能选择面板专用列表（两档：用户技能 + 内置技能，内置技能固定在后），
   * 由 skills 收窄派生；会话视图气泡反解析仍消费未收窄的 skills，避免被隐藏技能丢展示名。
   */
  pickerSkills: SkillCard[];
};

export function hideSupersededLegacySkills(skills: SkillCard[]): SkillCard[] {
  if (!skills.some((skill) => skill.name.trim() === MOBILEWORK_SKILL_CREATOR_SKILL_ID)) {
    return skills;
  }
  return skills.filter(
    (skill) => !LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS.some(
      (legacyId) => legacyId === skill.name.trim(),
    ),
  );
}

/**
 * 首页任务输入框技能选择面板的技能列表（唯一权威来源，`/` 菜单与技能按钮面板共用
 * 同一份，避免两处内容不一致）：
 * - 用户技能档：技能市场已安装 + 用户添加，口径与专家页「已安装技能」一致——复用
 *   filterInstalledTabSkills 的排除法，不另立判据；按最近使用 → 安装 → 上传时间倒序，
 *   缺时间戳的保持引擎原序排在末尾；
 * - 内置技能档：三个系统技能，按 PICKER_BUILTIN_SYSTEM_SKILL_IDS 固定顺序，始终排在
 *   用户技能之后（不参与上面的时间排序，用过也不上浮）。
 * 其余预置技能一律不展示。
 */
export function buildSkillPickerSkillList(
  skills: readonly SkillCard[],
  displayState: ExpertSkillDisplayState,
): SkillCard[] {
  const userTier = filterInstalledTabSkills(
    skills.map((skill) => ({ id: skill.name, skill })),
    displayState.overrides,
    {
      presetSkillIds: displayState.presetSkillIds,
      bundledExpertSkillIds: displayState.bundledExpertSkillIds,
    },
  );

  const orderedUserTier = userTier
    .map((entry, index) => {
      const override = displayState.overrides[entry.skill.name];
      const at = override?.lastUsedAt ?? override?.installedAt ?? override?.uploadedAt ?? null;
      return { skill: entry.skill, index, at };
    })
    .sort((a, b) => {
      if (a.at === null && b.at === null) return a.index - b.index;
      if (a.at === null) return 1;
      if (b.at === null) return -1;
      return b.at - a.at || a.index - b.index;
    })
    .map((entry) => entry.skill);

  const byName = new Map(skills.map((skill) => [canonicalSkillId(skill.name), skill]));
  const builtinTier = PICKER_BUILTIN_SYSTEM_SKILL_IDS
    .map((id) => byName.get(canonicalSkillId(id)))
    .filter((skill): skill is SkillCard => skill !== undefined);

  return [...orderedUserTier, ...builtinTier];
}

/**
 * 会话视图（输入框胶囊、消息气泡反解析）消费的技能列表排序：registry 中已安装
 * （技能市场安装/本地导入）的技能排在前面，其余维持引擎返回的原始顺序（稳定排序）。
 * 安装失败的条目不置顶。首页技能选择面板不再用它——选择器改为两档分组排序
 * （见 buildSkillPickerSkillList）。
 */
export function sortInstalledSkillsFirst(
  skills: SkillCard[],
  overrides: SkillOverrides,
): SkillCard[] {
  const rank = (skill: SkillCard) => {
    const entry = overrides[skill.name];
    return entry?.installed === true && entry.installFailed !== true ? 0 : 1;
  };
  return skills
    .map((skill, index) => ({ skill, index }))
    .sort((a, b) => rank(a.skill) - rank(b.skill) || a.index - b.index)
    .map((entry) => entry.skill);
}

export function buildSessionSkillDisplayState(
  skills: SkillCard[],
  metadataByName: ReadonlyMap<string, SkillDisplayMetadata>,
  overrides?: SkillOverrides,
): SessionSkillDisplayState {
  const ordered = overrides ? sortInstalledSkillsFirst(skills, overrides) : skills;
  const localizedSkills = applyExpertSkillDisplayMetadata(
    hideSupersededLegacySkills(ordered),
    metadataByName,
  );
  return {
    skills: localizedSkills,
    displayNames: {
      ...buildSkillDisplayNameRecordFromMetadata(metadataByName),
      ...buildSkillDisplayNameRecord(localizedSkills),
    },
    pickerSkills: [],
  };
}

export function buildVisibleSessionSkillDisplayState(
  skills: SkillCard[],
  displayState: ExpertSkillDisplayState,
): SessionSkillDisplayState {
  const visible = skills.filter(
    (skill) => isSkillInvokeEnabled(skill.name, displayState.overrides),
  );
  const state = buildSessionSkillDisplayState(
    visible,
    displayState.metadataByName,
    displayState.overrides,
  );
  return {
    ...state,
    pickerSkills: buildSkillPickerSkillList(state.skills, displayState),
  };
}

export function skillPromptRequestText(machineName: string): string {
  return `Load [skill ${canonicalSkillId(machineName)}] and follow its instructions.`;
}

export const USER_SKILL_PROMPT_TOKEN_SOURCE =
  String.raw`(?:Load \[skill [^\]]+\] and follow its instructions\.|\[skill [^\]]+\])`;

export function skillNameFromUserPromptToken(token: string): string | null {
  const bracketMatch = token.match(/^(?:Load )?\[skill ([^\]]+)\](?: and follow its instructions\.)?$/);
  return bracketMatch?.[1] ? canonicalSkillId(bracketMatch[1]) || null : null;
}

export type UserSkillPromptDisplayPart =
  | { type: "text"; text: string }
  | { type: "skill"; machineName: string; displayName: string; source: string };

export function buildUserSkillPromptDisplayParts(
  text: string,
  displayNames: Readonly<Record<string, string>>,
): UserSkillPromptDisplayPart[] {
  const tokenPattern = new RegExp(`(${USER_SKILL_PROMPT_TOKEN_SOURCE})`, "g");
  const parts: UserSkillPromptDisplayPart[] = [];

  const appendText = (value: string) => {
    if (!value) return;
    const previous = parts[parts.length - 1];
    if (previous?.type === "text") {
      previous.text += value;
      return;
    }
    parts.push({ type: "text", text: value });
  };

  for (const segment of text.split(tokenPattern)) {
    if (!segment) continue;
    const machineName = skillNameFromUserPromptToken(segment);
    const displayName = machineName ? displayNames[machineName]?.trim() : "";
    if (!machineName || !displayName) {
      appendText(segment);
      continue;
    }
    parts.push({ type: "skill", machineName, displayName, source: segment });
  }

  return parts;
}

type SkillToolState =
  | "input-streaming"
  | "input-available"
  | "approval-requested"
  | "approval-responded"
  | "output-available"
  | "output-error"
  | "output-denied";

export function skillToolDisplayName(
  machineName: string,
  displayNames: Readonly<Record<string, string>>,
): string {
  return resolveSkillDisplayName(machineName.trim(), displayNames);
}

export function skillToolSummaryTitle(
  machineName: string,
  displayNames: Readonly<Record<string, string>>,
): string {
  const displayName = skillToolDisplayName(machineName, displayNames);
  return displayName ? `加载技能 ${displayName}` : "加载技能";
}

export function skillToolTitle(
  machineName: string,
  state: SkillToolState,
  displayNames: Readonly<Record<string, string>>,
): string {
  const displayName = skillToolDisplayName(machineName, displayNames);
  if (state === "output-error") {
    return displayName ? `尝试加载技能 ${displayName}` : "尝试加载技能";
  }
  if (state !== "output-available") {
    return displayName ? `正在加载技能 ${displayName}` : "正在加载技能";
  }
  return skillToolSummaryTitle(machineName, displayNames);
}
