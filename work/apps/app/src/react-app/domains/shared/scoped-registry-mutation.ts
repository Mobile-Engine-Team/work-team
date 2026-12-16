type ScopedRegistryValue = Record<string, unknown>;

export type ScopedRegistryStorage<T extends ScopedRegistryValue> = {
  read: (accountId: string, path: string, initial: T) => Promise<T>;
  write: (accountId: string, path: string, value: T) => Promise<void>;
};

type ScopedRegistryMutationOptions<T extends ScopedRegistryValue> = {
  accountId: string;
  path: string;
  initial: T;
  storage: ScopedRegistryStorage<T>;
  mutate: (current: T) => T | Promise<T>;
  shouldWrite?: (current: T, next: T) => boolean;
};

const mutationQueues = new Map<string, Promise<void>>();

function mutationKey(accountId: string, path: string): string {
  return JSON.stringify([accountId, path]);
}

export function mutateScopedRegistry<T extends ScopedRegistryValue>(
  options: ScopedRegistryMutationOptions<T>,
): Promise<{ current: T; next: T }> {
  const key = mutationKey(options.accountId, options.path);
  const previous = mutationQueues.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(async () => {
    const current = await options.storage.read(options.accountId, options.path, options.initial);
    const next = await options.mutate(current);
    if (options.shouldWrite?.(current, next) !== false) {
      await options.storage.write(options.accountId, options.path, next);
    }
    return { current, next };
  });
  const settled = result.then(() => undefined, () => undefined);
  mutationQueues.set(key, settled);
  void settled.finally(() => {
    if (mutationQueues.get(key) === settled) mutationQueues.delete(key);
  });
  return result;
}

export function createRegistryRevisionGuard(): {
  current: () => number;
  advance: () => number;
  isCurrent: (revision: number) => boolean;
} {
  let revision = 0;
  return {
    current: () => revision,
    advance: () => {
      revision += 1;
      return revision;
    },
    isCurrent: (candidate) => candidate === revision,
  };
}

export function resetScopedRegistryMutationQueuesForTests(): void {
  mutationQueues.clear();
}
