/** Pick the first non-empty string/number field from a row-like object. */
function pickStr(row: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/**
 * Values the issue route / GET /api/issues/:id can resolve:
 * UUID, dashed ULID-style ids, and PREFIX-123 identifiers.
 */
export function looksLikeIssueRef(value: string) {
  if (!value) return false;
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    return true;
  }
  if (/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(value)) return true;
  if (/^[A-Z][A-Z0-9]*-\d+$/i.test(value)) return true;
  return false;
}

function issueRefInText(value: string) {
  const match = value.match(/\b([A-Z][A-Z0-9]*-\d+)\b/i);
  return match?.[1] ?? "";
}

/**
 * Resolve a navigable issue id from a DataTable / dataset row.
 * Agents often put `TEAM-9` (or only the title) instead of `issueId` UUID —
 * the host must still open the task.
 */
export function resolveIssueId(
  row: Record<string, unknown>,
  fallbackId = "",
) {
  const explicit = pickStr(
    row,
    "issueId",
    "issue_id",
    "taskId",
    "task_id",
    "issueID",
    "identifier",
    "编号",
  );
  if (looksLikeIssueRef(explicit)) return explicit;

  const id = pickStr(row, "id") || fallbackId;
  if (looksLikeIssueRef(id)) return id;

  for (const key of ["任务", "title", "标题", "name", "任务标题"]) {
    const found = issueRefInText(pickStr(row, key));
    if (found) return found;
  }
  if (fallbackId) {
    const found = issueRefInText(fallbackId);
    if (found) return found;
  }
  return "";
}
