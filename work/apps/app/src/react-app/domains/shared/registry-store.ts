import { create } from "zustand";

import { readScoped, writeScoped } from "../auth/mobilework-client";
import { mutateScopedRegistry } from "./scoped-registry-mutation";

/**
 * Cross-instance registry store — the shared reactive backing for `useRegistry`.
 *
 * Previously each `useRegistry` call cached its own `useState` snapshot loaded
 * once at mount, so two components on the same (accountId, path) never saw each
 * other's writes: adding a custom connector on the config page only appeared in
 * the composer's picker after a remount ("需要重新打开后才显示"). Lifting the
 * state into one module-singleton store keyed by (accountId, path) makes every
 * consumer of the same registry share a single value that updates in place.
 *
 * This store deliberately lives at the `domains/shared` layer (next to the hook
 * it backs), following the codebase's per-domain store convention — it is NOT
 * merged into the app-shell `kernel/store.ts`, which is reserved for server /
 * workspace session globals.
 */

type RegistryEntry = {
  /** Latest merged value. `unknown` because one store holds many differently-typed registries. */
  data: unknown;
  /** A read is in flight and no value has landed yet. */
  loading: boolean;
  /** A read has completed — later mounts keep this snapshot visible while refreshing from disk. */
  loaded: boolean;
};

type RegistryValue = Record<string, unknown>;

export type RegistryStorage = {
  read: (accountId: string, path: string, initial: RegistryValue) => Promise<RegistryValue>;
  write: (accountId: string, path: string, value: RegistryValue) => Promise<void>;
};

type RegistryStore = {
  entries: Record<string, RegistryEntry>;
  /** Load a registry once and reuse its shared snapshot. */
  ensureLoaded: (accountId: string, path: string, initial: unknown) => Promise<void>;
  /** Refresh after a consumer remount or an out-of-band write. */
  reload: (accountId: string, path: string, initial: unknown) => Promise<void>;
  /** Merge a single key into the registry and persist. */
  setKey: (accountId: string, path: string, initial: unknown, key: string, value: unknown) => Promise<void>;
  /** Merge a partial object into the registry and persist. */
  update: (accountId: string, path: string, initial: unknown, partial: Record<string, unknown>) => Promise<void>;
  /** Update one key from the latest persisted value. */
  updateKey: (
    accountId: string,
    path: string,
    initial: unknown,
    key: string,
    update: (current: unknown) => unknown,
  ) => Promise<void>;
};

/** NUL separator — can't appear in an accountId or path, so composite keys never collide. */
const SEP = "\u0000";
/** Composite key for a registry entry. Exported so the hook selects the same slot the store writes. */
export const registryKeyOf = (accountId: string, path: string) => `${accountId}${SEP}${path}`;

function registryValue(value: unknown): RegistryValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

export function createRegistryStore(storage: RegistryStorage) {
  const inFlight = new Map<string, Promise<void>>();
  const queuedRefreshes = new Map<string, Promise<void>>();
  const revisions = new Map<string, number>();

  const revisionOf = (key: string): number => revisions.get(key) ?? 0;
  const advanceRevision = (key: string): number => {
    const revision = revisionOf(key) + 1;
    revisions.set(key, revision);
    return revision;
  };

  return create<RegistryStore>((set, get) => {
    const loadRegistry = (
      accountId: string,
      path: string,
      initial: unknown,
      force: boolean,
    ): Promise<void> => {
      const key = registryKeyOf(accountId, path);
      const fallback = registryValue(initial);
      const existing = inFlight.get(key);
      if (existing) {
        if (!force) return existing;
        const queued = queuedRefreshes.get(key);
        if (queued) return queued;

        const queuedRevision = advanceRevision(key);
        const followUp = existing
          .then(() => {
            if (queuedRefreshes.get(key) === followUp) queuedRefreshes.delete(key);
            if (revisionOf(key) !== queuedRevision) return;
            return loadRegistry(accountId, path, initial, true);
          })
          .finally(() => {
            if (queuedRefreshes.get(key) === followUp) queuedRefreshes.delete(key);
          });
        queuedRefreshes.set(key, followUp);
        return followUp;
      }
      if (!force && get().entries[key]?.loaded) return Promise.resolve();

      const revision = force ? advanceRevision(key) : revisionOf(key);
      set((state) => ({
        entries: {
          ...state.entries,
          [key]: {
            data: force ? state.entries[key]?.data ?? fallback : fallback,
            loading: true,
            loaded: force ? state.entries[key]?.loaded ?? false : false,
          },
        },
      }));

      const promise = storage
        .read(accountId, path, fallback)
        .then((value) => {
          if (revisionOf(key) !== revision) return;
          set((state) => ({
            entries: {
              ...state.entries,
              [key]: { data: value, loading: false, loaded: true },
            },
          }));
        })
        .catch(() => {
          if (revisionOf(key) !== revision) return;
          set((state) => {
            const current = state.entries[key];
            return {
              entries: {
                ...state.entries,
                [key]: {
                  data: current?.data ?? fallback,
                  loading: false,
                  loaded: current?.loaded ?? false,
                },
              },
            };
          });
        })
        .finally(() => {
          if (inFlight.get(key) === promise) inFlight.delete(key);
        });
      inFlight.set(key, promise);
      return promise;
    };

    /** Read current value from the store (or `initial`), apply `merge`, store it, and persist. */
    const writeMerged = async (
      accountId: string,
      path: string,
      initial: unknown,
      merge: (current: Record<string, unknown>) => Record<string, unknown>,
    ): Promise<void> => {
      const key = registryKeyOf(accountId, path);
      const revision = advanceRevision(key);
      const fallback = registryValue(initial);
      const current = registryValue(get().entries[key]?.data ?? fallback);
      const next = merge(current);
      set((state) => ({
        entries: { ...state.entries, [key]: { data: next, loading: false, loaded: true } },
      }));
      const result = await mutateScopedRegistry({
        accountId,
        path,
        initial: fallback,
        storage,
        mutate: merge,
      });
      if (revisionOf(key) !== revision) return;
      set((state) => ({
        entries: { ...state.entries, [key]: { data: result.next, loading: false, loaded: true } },
      }));
    };

    return {
      entries: {},

      ensureLoaded: (accountId, path, initial) => loadRegistry(accountId, path, initial, false),

      reload: (accountId, path, initial) => loadRegistry(accountId, path, initial, true),

      setKey: (accountId, path, initial, key, value) => {
        return writeMerged(accountId, path, initial, (current) => ({ ...current, [key]: value }));
      },

      update: (accountId, path, initial, partial) => {
        return writeMerged(accountId, path, initial, (current) => ({ ...current, ...partial }));
      },

      updateKey: (accountId, path, initial, key, update) => {
        return writeMerged(accountId, path, initial, (current) => ({
          ...current,
          [key]: update(current[key]),
        }));
      },
    };
  });
}

export const useRegistryStore = createRegistryStore({
  read: (accountId, path, initial) => readScoped<RegistryValue>(accountId, path, initial),
  write: (accountId, path, value) => writeScoped(accountId, path, value),
});
