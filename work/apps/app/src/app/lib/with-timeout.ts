export class WithTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = "WithTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Race a promise against a hard timeout. Boot-path IPC/fetch calls can
 * otherwise pend forever when the main process or server handler is blocked
 * (e.g. engine cold start), wedging the startup overlay on a step whose
 * request never settles. The timeout is a safety net, not an SLA — choose
 * values well above the healthy-path latency.
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new WithTimeoutError(label, timeoutMs)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
