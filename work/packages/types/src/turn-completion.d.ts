export type AssistantCompletionInfo = {
  role?: string;
  error?: unknown;
  time?: { created?: number; completed?: number };
  finish?: string;
  summary?: unknown;
  compacted?: boolean;
};

export type TurnEndMessageInfo = AssistantCompletionInfo & {
  id?: string;
  parentID?: string;
};

export type TurnEndMessage = { info: TurnEndMessageInfo; parts?: readonly unknown[] };

export type TurnEndMessagesData = ReadonlyArray<TurnEndMessage>;

export type RunTranscriptOutcome = "completed" | "unfinished" | "no-output";

export declare function isCompletedAssistantMessage(info: unknown): boolean;

export declare function isAssistantContinuationToolPart(part: unknown): boolean;

export declare function isCompletedAssistantTurn(info: unknown, hasToolParts?: boolean): boolean;

export declare function isCompletedCompactionSummary(info: unknown): boolean;

export type CompactionSummaryOutcome = "running" | "completed" | "failed";

export declare function classifyCompactionSummaryOutcome(info: unknown): CompactionSummaryOutcome;

export declare function selectLastAssistantForRun<T>(
  messages: readonly T[],
  userMessageId: string,
): T | undefined;

export declare function classifyRunOutcomeFromTranscript(
  messages: readonly unknown[],
  generation: string,
): RunTranscriptOutcome;
