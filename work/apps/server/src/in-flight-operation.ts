/** 仅合并在途调用；失败或成功结束后，下次显式调用仍会真正执行。 */
export function shareInFlight<Result>(operation: () => Promise<Result>): () => Promise<Result> {
  let inFlight: Promise<Result> | null = null;
  return () => {
    if (inFlight) return inFlight;
    const pending = Promise.resolve().then(operation);
    inFlight = pending;
    void pending.finally(() => { if (inFlight === pending) inFlight = null; }).catch(() => {});
    return pending;
  };
}
