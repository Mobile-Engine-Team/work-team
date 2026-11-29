/**
 * Abortable wait shared by renderer and Electron retry budgets.
 *
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function sleep(ms, signal) {
  const aborted = () => new DOMException("Aborted", "AbortError");
  if (signal?.aborted) return Promise.reject(aborted());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(onDone, ms);
    function cleanup() {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    function onDone() {
      cleanup();
      resolve();
    }
    function onAbort() {
      cleanup();
      reject(aborted());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * @param {{ baseMs: number; maxMs: number; attempts: number }} options
 */
export function exponentialDelays(options) {
  return Array.from({ length: options.attempts }, (_, attempt) =>
    Math.min(options.baseMs * 2 ** attempt, options.maxMs));
}

/**
 * Run a labeled, declarative retry budget. Returning undefined retries; any
 * other result completes the budget.
 *
 * @template T
 * @param {{
 *   label: string;
 *   delays: readonly number[];
 *   attempt: (attempt: number) => Promise<T | undefined>;
 *   signal?: AbortSignal;
 *   sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
 * }} options
 * @returns {Promise<T | undefined>}
 */
export async function runWithBudget(options) {
  const wait = options.sleepFn ?? sleep;
  const max = options.delays.length;
  for (let index = 0; index < max; index += 1) {
    await wait(options.delays[index] ?? 0, options.signal);
    console.debug(`[retry] ${options.label} attempt ${index + 1}/${max}`);
    const result = await options.attempt(index);
    if (result !== undefined) return result;
  }
  return undefined;
}
