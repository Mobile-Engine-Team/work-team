export type CanonicalResultFileInput = {
  output_paths: string[];
  label: string;
};

const RESULT_FILE_PATH_FIELDS = ["output_paths", "output_path", "paths", "path"] as const;

function fieldValue(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}
function stringValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

export function normalizeResultFilePaths(input: unknown): string[] {
  for (const field of RESULT_FILE_PATH_FIELDS) {
    const values = stringValues(fieldValue(input, field))
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length === 0) continue;
    return Array.from(new Set(values));
  }
  return [];
}

export function resultFileTextField(input: unknown, key: "label" | "title"): string | undefined {
  const value = fieldValue(input, key);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function canonicalResultFileInput(
  paths: string[],
  label?: string,
): CanonicalResultFileInput {
  return {
    output_paths: Array.from(new Set(paths.map((path) => path.trim()).filter(Boolean))),
    label: label?.trim() || "本轮交付文件",
  };
}
