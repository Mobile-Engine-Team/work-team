export type OutputLengthRecovery = {
  state: "pending" | "continued" | "failed" | "cancelled";
  rootMessageId: string;
  continuationMessageId?: string;
  reason?: string;
};
export declare const MAX_OUTPUT_LENGTH_CONTINUATIONS = 3;
export declare const OUTPUT_LENGTH_CONTINUATION_TEXT: string;
export declare function outputLengthRecovery(info: unknown): OutputLengthRecovery | undefined;
export declare function isRecoveringOutputLength(info: unknown): boolean;
export declare function isOutputLengthFailure(info: unknown): boolean;
export declare function isOutputLengthContinuation(info: unknown): boolean;
