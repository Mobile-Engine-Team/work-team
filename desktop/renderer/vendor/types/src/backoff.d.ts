export function sleep(ms: number, signal?: AbortSignal): Promise<void>;

export function exponentialDelays(options: {
  baseMs: number;
  maxMs: number;
  attempts: number;
}): number[];

export function runWithBudget<T>(options: {
  label: string;
  delays: readonly number[];
  attempt: (attempt: number) => Promise<T | undefined>;
  signal?: AbortSignal;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): Promise<T | undefined>;
