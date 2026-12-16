export type CompactionValidationReason = "empty" | "busy" | "invalid" | "unavailable";

/** 操作校验与模型执行失败分开，调用方只展示操作提示。 */
export class CompactionValidationError extends Error {
  readonly reason: CompactionValidationReason;
  constructor(reason: CompactionValidationReason) {
    super(reason);
    this.name = "CompactionValidationError";
    this.reason = reason;
  }
}

export function assertManualCompactionAllowed(input: {
  available: boolean;
  hasContext: boolean;
  busy: boolean;
  arguments: string;
  attachmentCount: number;
}): void {
  if (!input.available) throw new CompactionValidationError("unavailable");
  if (!input.hasContext) throw new CompactionValidationError("empty");
  if (input.busy) throw new CompactionValidationError("busy");
  if (input.arguments.trim() || input.attachmentCount) throw new CompactionValidationError("invalid");
}
