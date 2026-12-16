import { t } from "../../i18n";

/** Raw English string — used for prefix matching against stored titles. */
export const DEFAULT_SESSION_TITLE = "New session";

/** Title-agent 未返回前，用首条用户消息做任务名时的最大字符数。 */
export const PENDING_SESSION_TITLE_MAX_CHARS = 50;

/**
 * 标题栏展示盒宽度：按 1em ≈ 1 个汉字估算，留给 50 字 + `...`。
 * CSS `truncate` 只应在视口比这更窄时再裁，避免未到 50 字就被 360px 截断。
 */
export const PENDING_SESSION_TITLE_MAX_WIDTH = `${PENDING_SESSION_TITLE_MAX_CHARS + 3}em`;

const GENERATED_SESSION_TITLE_PREFIX = `${DEFAULT_SESSION_TITLE} - `;

/** The engine derives a fork's title from the parent's by appending/incrementing
 * ` (fork #N)`, which also lands on generated default titles. */
const FORK_TITLE_SUFFIX = / \(fork #\d+\)$/;

export function isGeneratedSessionTitle(title: string | null | undefined) {
  const trimmed = title?.trim() ?? "";
  if (!trimmed.startsWith(GENERATED_SESSION_TITLE_PREFIX)) return false;
  const suffix = trimmed
    .slice(GENERATED_SESSION_TITLE_PREFIX.length)
    .replace(FORK_TITLE_SUFFIX, "")
    .trim();
  return Boolean(suffix) && Number.isFinite(Date.parse(suffix));
}

/**
 * 引擎默认时间戳标题替换成「新建会话」之前的占位文案：取用户首条消息，
 * 超过 {@link PENDING_SESSION_TITLE_MAX_CHARS} 个字符时截断并加 `...`。
 * 不写回引擎 —— 自定义 title 会抑制 title agent。
 */
export function previewTitleFromUserMessage(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  if (chars.length <= PENDING_SESSION_TITLE_MAX_CHARS) return normalized;
  return `${chars.slice(0, PENDING_SESSION_TITLE_MAX_CHARS).join("")}...`;
}

export function getDisplaySessionTitle(
  title: string | null | undefined,
  fallback?: string,
) {
  const trimmed = title?.trim() ?? "";
  if (!trimmed || isGeneratedSessionTitle(trimmed)) {
    const pending = fallback?.trim();
    if (pending) return pending;
    return t("session.default_title");
  }
  return trimmed;
}
