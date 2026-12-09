export const LIBRARY_SECTIONS = [
  {
    id: "skills",
    label: "技能",
    hint: "Skill 能力沉淀",
  },
  {
    id: "models",
    label: "模型",
    hint: "模型与供应商",
  },
  {
    id: "memory",
    label: "记忆",
    hint: "长期记忆",
  },
  {
    id: "knowledge",
    label: "知识库",
    hint: "知识沉淀",
  },
  {
    id: "tools",
    label: "工具",
    hint: "工具与连接器",
  },
] as const;

export type LibrarySectionId = (typeof LIBRARY_SECTIONS)[number]["id"];

export const DEFAULT_LIBRARY_SECTION: LibrarySectionId = "skills";

export function resolveLibrarySection(raw: string | null | undefined): LibrarySectionId {
  const match = LIBRARY_SECTIONS.find((item) => item.id === raw);
  return match?.id ?? DEFAULT_LIBRARY_SECTION;
}
