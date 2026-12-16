const webExpertContentLoaders = import.meta.glob<string>(
  "../../../../../desktop/resources/presets/experts/*.md",
  { query: "?raw", import: "default" },
);

export async function loadWebExpertContent(id: string): Promise<string> {
  const load = webExpertContentLoaders[`../../../../../desktop/resources/presets/experts/${id}.md`];
  return load ? await load() : "";
}
