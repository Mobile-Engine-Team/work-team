import { NativeResourcePage, type ResourcePageProps } from "@resources/native";

export function LibrarySkillsPage(props: Omit<ResourcePageProps, "section">) {
  return <NativeResourcePage section="skills" {...props} />;
}
