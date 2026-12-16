/**
 * Deep secret redaction for diagnostic bundles (问题报告) and any config/env
 * that leaves the device. Returns a *new* structure (never mutates the input);
 * any object key whose name looks secret has its value replaced with the
 * {@link REDACTED} sentinel, recursively, with cycle protection.
 *
 * Key-name based by design (not value heuristics) to avoid false positives on
 * legitimate content. Callers may pass extra exact key names via `extraKeys`.
 */

export const REDACTED = "***REDACTED***";

/** Substring patterns that mark a key's value as sensitive. */
const SECRET_KEY_PATTERN =
  /(token|secret|password|passwd|pwd|authorization|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|secretid|credential|cookie|bearer|private[_-]?key|client[_-]?secret|refresh)/i;

function isSecretKey(key: string, extraKeys: Set<string>): boolean {
  return extraKeys.has(key) || SECRET_KEY_PATTERN.test(key);
}

function redactValue(value: unknown, extraKeys: Set<string>, seen: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, extraKeys, seen));
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = isSecretKey(key, extraKeys) ? REDACTED : redactValue(child, extraKeys, seen);
    }
    return out;
  }
  return value;
}

/**
 * Deep-clone `value`, replacing secret-looking keys' values with {@link REDACTED}.
 * @param extraKeys additional exact key names to treat as secret.
 */
export function redact<T>(value: T, extraKeys: readonly string[] = []): T {
  return redactValue(value, new Set(extraKeys), new WeakSet()) as T;
}
