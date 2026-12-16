export const EXECUTION_IDENTITY_ERROR: Readonly<{
  id: "executionIdentityStale"; code: "MW101013001"; causeCode: "execution_identity_stale";
  retryable: false; action: "REFRESH";
}>;
export type ExecutionIdentity = Readonly<{
  accountId: string;
  authSessionId: string;
  identityGeneration: number;
}>;
export type ScopedRequestOptions = { expectedIdentity: ExecutionIdentity };
export const EXECUTION_CONTEXT_HEADER: "X-MobileWork-Execution-Context";
export function runtimeCommandRequiresIdentity(command: string): boolean;
export function isExecutionIdentity(value: unknown): value is ExecutionIdentity;
export function sameExecutionIdentity(left: unknown, right: unknown): boolean;
export class ExecutionIdentityStaleError extends Error {
  readonly errorId: typeof EXECUTION_IDENTITY_ERROR.id;
  readonly errorCode: typeof EXECUTION_IDENTITY_ERROR.code;
  readonly retryable: typeof EXECUTION_IDENTITY_ERROR.retryable;
  readonly action: typeof EXECUTION_IDENTITY_ERROR.action;
  readonly causeCode: "execution_identity_stale";
}
export function assertExecutionIdentity(expected: ExecutionIdentity, current: ExecutionIdentity | null): void;
