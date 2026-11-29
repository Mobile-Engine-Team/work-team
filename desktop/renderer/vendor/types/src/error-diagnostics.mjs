const SENSITIVE_KEY_PATTERN = /(authorization|cookie|token|secret|password|passwd|api[_-]?key|private[_-]?key)/i;

export function createMobileWorkTraceId(boundary = "error") {
  try {
    const value = globalThis.crypto?.randomUUID?.();
    if (typeof value === "string" && value) return value;
  } catch {
    // Older runtimes may not expose Web Crypto.
  }
  return `${boundary}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function redactMobileWorkDiagnosticText(value) {
  let text = String(value ?? "");
  text = text.replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 [REDACTED]");
  text = text.replace(
    /([?&](?:access_token|auth|authorization|code|key|password|secret|token)=)[^&#\s]*/gi,
    "$1[REDACTED]",
  );
  text = text.replace(
    /\b(authorization|cookie|token|secret|password|passwd|api[_-]?key|private[_-]?key)\b\s*[:=]\s*([^\s,;]+)/gi,
    "$1=[REDACTED]",
  );
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]");
  text = text.replace(/(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)/g, "[REDACTED_PHONE]");
  text = text.replace(/(?:[A-Za-z]:\\|\/(?:Users|home|private|var|tmp)\/)[^\s"'<>]+/g, "[REDACTED_PATH]");
  return text;
}

function redactDiagnosticValue(value, key, seen) {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) return "[REDACTED]";
  if (typeof value === "string") return redactMobileWorkDiagnosticText(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";

  seen.add(value);
  if (Array.isArray(value)) {
    const output = value.map((item) => redactDiagnosticValue(item, key, seen));
    seen.delete(value);
    return output;
  }

  const output = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    output[entryKey] = redactDiagnosticValue(entryValue, entryKey, seen);
  }
  seen.delete(value);
  return output;
}

export function redactMobileWorkDiagnosticValue(value, key) {
  return redactDiagnosticValue(value, key, new WeakSet());
}
