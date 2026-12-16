export type PermissionLevel = "L0" | "L1" | "L2" | "L3";

/** 等级 → 系统处置：auto=后台放行；card=普通确认；card_high_risk=高风险强确认。 */
export type PermissionDisposition = "auto" | "card" | "card_high_risk";

export function permissionLevelRank(level: string): number;

export function permissionLevelDisposition(level: string): PermissionDisposition;

export function isSessionGrantableLevel(level: string): boolean;

export function permissionCategoryKey(input: {
  permission: string;
  level: string;
  impactKind: string;
  location?: string | null;
}): string;
