export const PRODUCT_PREFIX: "MW-V";
export const PRODUCT_VERSION_PREFIX: "MW-V";
export const PRODUCT_VERSION_PATTERN: RegExp;

export interface ParsedProductVersion {
  major: number;
  minor: number;
  patch: number;
}

export function parseProductVersion(value: unknown): ParsedProductVersion | null;
export function formatProductVersion(parsed: ParsedProductVersion): string;
export function compareProductVersions(left: unknown, right: unknown): -1 | 0 | 1 | null;
export function isProductVersionNewer(candidate: unknown, current: unknown): boolean | null;
