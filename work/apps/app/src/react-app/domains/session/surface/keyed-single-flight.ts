/** Reuse one in-flight action per key while allowing different sessions to proceed independently. */
export function runKeyedSingleFlight<T>(
  requests: Map<string, Promise<T>>,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = requests.get(key);
  if (existing) return existing;

  const request = Promise.resolve().then(run);
  requests.set(key, request);
  void request.then(
    () => {
      if (requests.get(key) === request) requests.delete(key);
    },
    () => {
      if (requests.get(key) === request) requests.delete(key);
    },
  );
  return request;
}
