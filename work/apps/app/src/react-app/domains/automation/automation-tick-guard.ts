/** Reuse one in-flight automation tick per account while allowing accounts to run independently. */
export function runKeyedAutomationTick<T>(
  requests: Map<string, Promise<T>>,
  accountId: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = requests.get(accountId);
  if (existing) return existing;

  const request = Promise.resolve().then(run);
  requests.set(accountId, request);
  void request.then(
    () => {
      if (requests.get(accountId) === request) requests.delete(accountId);
    },
    () => {
      if (requests.get(accountId) === request) requests.delete(accountId);
    },
  );
  return request;
}
