export type ScopedRegistryWrittenChange = {
  accountId: string;
  path: string;
};

type ScopedRegistryWrittenListener = (change: ScopedRegistryWrittenChange) => void;

const listeners = new Set<ScopedRegistryWrittenListener>();

export function subscribeScopedRegistryWritten(listener: ScopedRegistryWrittenListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyScopedRegistryWritten(change: ScopedRegistryWrittenChange): void {
  for (const listener of listeners) listener(change);
}

export function resetScopedRegistryWrittenListenersForTests(): void {
  listeners.clear();
}
