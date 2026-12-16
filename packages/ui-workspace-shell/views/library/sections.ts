export const LIBRARY_SECTIONS = [
  { id: "skills", label: "技能", hint: "专业技能" },
  { id: "tools", label: "工具与 MCP", hint: "工具与外部服务" },
  { id: "providers", label: "大模型供应商", hint: "团队模型与接口" },
] as const;

export type LibrarySectionId = (typeof LIBRARY_SECTIONS)[number]["id"];
export const DEFAULT_LIBRARY_SECTION: LibrarySectionId = "skills";

export function resolveLibrarySection(raw: string | null | undefined): LibrarySectionId {
  return LIBRARY_SECTIONS.find(item => item.id === raw)?.id ?? DEFAULT_LIBRARY_SECTION;
}
