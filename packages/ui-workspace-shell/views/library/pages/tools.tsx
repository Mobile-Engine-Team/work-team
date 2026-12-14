import { NativeResourcePage, type ResourcePageProps } from "@resources/native";

export function LibraryToolsPage(props: Omit<ResourcePageProps, "section">) {
  return <NativeResourcePage section="tools" {...props} />;
}
