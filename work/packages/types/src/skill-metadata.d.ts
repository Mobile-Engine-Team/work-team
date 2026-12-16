export declare const SKILL_NAME_MAX_LENGTH: number;
export declare const SKILL_DESCRIPTION_MAX_LENGTH: number;
export declare const SKILL_NAME_PATTERN: RegExp;
export declare const SKILL_FRONTMATTER_PATTERN: RegExp;

export type SkillMetadataRule =
  | "name-missing"
  | "name-invalid"
  | "name-too-long"
  | "description-missing"
  | "description-too-long";

export type SkillMetadataViolation = {
  rule: SkillMetadataRule;
  value?: string;
  actualLength?: number;
};

export declare function checkSkillMetadataViolation(metadata: {
  name?: unknown;
  description?: unknown;
}): SkillMetadataViolation | null;
