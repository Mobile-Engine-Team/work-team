/** Trimmed DID; empty / non-string values hide the security-cert icon. */
export function visibleDidValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const did = value.trim();
  return did.length > 0 ? did : null;
}

/** First non-empty DID among list/detail/catalog fallbacks. */
export function firstVisibleDid(...values: readonly unknown[]): string | null {
  for (const value of values) {
    const did = visibleDidValue(value);
    if (did) return did;
  }
  return null;
}

/** Spread onto list/detail records: `{ ...didContentField(record.didContent) }`. */
export function didContentField(value: unknown): { didContent: string } | Record<string, never> {
  const did = visibleDidValue(value);
  return did ? { didContent: did } : {};
}
