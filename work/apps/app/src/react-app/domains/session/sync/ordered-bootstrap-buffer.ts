/**
 * Holds ordered realtime events until an asynchronous safety policy is known.
 * Release is one-way: buffered events drain exactly once, then new events flow
 * through synchronously. Disposal drops pending and future work.
 */
export function createOrderedBootstrapBuffer<Event>(apply: (event: Event) => void) {
  let released = false;
  let disposed = false;
  const pending: Event[] = [];

  return {
    push(event: Event): void {
      if (disposed) return;
      if (released) {
        apply(event);
        return;
      }
      pending.push(event);
    },
    release(): void {
      if (released || disposed) return;
      released = true;
      for (const event of pending.splice(0)) apply(event);
    },
    dispose(): void {
      disposed = true;
      pending.splice(0);
    },
  };
}
