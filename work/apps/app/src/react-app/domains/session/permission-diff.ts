/**
 * 文件改动的差异摘要（SRS 4.1.10：L1 留痕与 L2/L3 卡片都必须给出变更文件数、
 * 增删行数与关键片段）。
 *
 * 两种数据形态：
 * - `metadata.diff` / `metadata.files[].diff`：统一 diff 文本（edit / multi_edit / write
 *   的权限请求，以及 edit / multi_edit 的完成态）；
 * - `metadata.filediff`：write 完成态的结构化结果（引擎已经算好 additions/deletions，
 *   没有统一 diff 文本）。
 *
 * 取不到就返回 undefined，不编造摘要。
 */

export type PermissionDiffSummary = {
  files: number;
  additions: number;
  deletions: number;
  snippet: string;
};

const SNIPPET_MAX_LINES = 6;
const SNIPPET_MAX_CHARS = 600;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 单条统一 diff 的统计（`createTwoFilesPatch` 形态：`---`/`+++`/`@@`/`+`/`-`）。 */
function summarizeUnifiedDiff(diff: string): {
  files: number;
  additions: number;
  deletions: number;
  snippet: string;
} {
  let files = 0;
  let additions = 0;
  let deletions = 0;
  const snippet: string[] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      files += 1;
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("@@")) continue;
    if (line.startsWith("+")) {
      additions += 1;
      if (snippet.length < SNIPPET_MAX_LINES && line.slice(1).trim()) snippet.push(line);
      continue;
    }
    if (line.startsWith("-")) {
      deletions += 1;
      if (snippet.length < SNIPPET_MAX_LINES && line.slice(1).trim()) snippet.push(line);
    }
  }
  return {
    files,
    additions,
    deletions,
    snippet: snippet.join("\n").slice(0, SNIPPET_MAX_CHARS),
  };
}

function structuredFilediffSummary(filediff: Record<string, unknown>): PermissionDiffSummary | null {
  if (typeof filediff.additions !== "number" || typeof filediff.deletions !== "number") {
    return null;
  }
  const after = typeof filediff.after === "string" ? filediff.after : "";
  return {
    files: 1,
    additions: filediff.additions,
    deletions: filediff.deletions,
    snippet: after
      .split("\n")
      .slice(0, SNIPPET_MAX_LINES)
      .map((line) => `+${line}`)
      .join("\n")
      .slice(0, SNIPPET_MAX_CHARS),
  };
}

export function summarizePermissionDiff(metadata: unknown): PermissionDiffSummary | undefined {
  const record = isRecord(metadata) ? metadata : {};
  const diffs: string[] = [];
  if (typeof record.diff === "string" && record.diff.trim()) diffs.push(record.diff);
  if (Array.isArray(record.files)) {
    for (const item of record.files) {
      if (isRecord(item) && typeof item.diff === "string" && item.diff.trim()) {
        diffs.push(item.diff);
      }
    }
  }
  if (diffs.length === 0) {
    return isRecord(record.filediff)
      ? (structuredFilediffSummary(record.filediff) ?? undefined)
      : undefined;
  }
  let files = 0;
  let additions = 0;
  let deletions = 0;
  let snippet = "";
  for (const diff of diffs) {
    const part = summarizeUnifiedDiff(diff);
    files += part.files || 1;
    additions += part.additions;
    deletions += part.deletions;
    if (!snippet) snippet = part.snippet;
  }
  if (Array.isArray(record.files) && record.files.length > files) {
    files = record.files.length;
  }
  return { files: Math.max(files, 1), additions, deletions, snippet };
}
