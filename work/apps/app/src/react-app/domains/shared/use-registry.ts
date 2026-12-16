/** @jsxImportSource react */
import { useCallback, useEffect, useRef } from "react";

import { useAccountId } from "../auth/auth-provider";
import { registryKeyOf, useRegistryStore } from "./registry-store";
import { subscribeScopedRegistryWritten } from "./scoped-registry-storage-events";

/**
 * Per-account registry overlay. Built-in presets are static; this hook stores
 * the user's per-account mutable state (enabled flags, favorites, connection
 * status, custom items) under a scoped JSON path and merges it on read.
 *
 * `T` is the override record keyed by item id.
 *
 * The value is held in the shared {@link useRegistryStore}, so every component
 * on the same (accountId, path) observes one another's writes live — adding a
 * custom connector on the config page shows up in the composer picker without a
 * remount. The hook is a thin, type-preserving view over that store.
 */
export function useRegistry<T extends Record<string, unknown>>(
  path: string,
  initial: T,
): {
  data: T;
  loading: boolean;
  update: (next: Partial<T>) => Promise<void>;
  setKey: <K extends keyof T>(key: K, value: T[K]) => Promise<void>;
  updateKey: <K extends keyof T>(key: K, update: (current: T[K] | undefined) => T[K]) => Promise<void>;
} {
  const accountId = useAccountId();
  // Stable fallback identity: callers pass a fresh `initial` every render, but
  // upstream memos key off `data` — reuse the first one so its ref never churns.
  const initialRef = useRef(initial);

  const reload = useRegistryStore((s) => s.reload);
  const storeSetKey = useRegistryStore((s) => s.setKey);
  const storeUpdate = useRegistryStore((s) => s.update);
  const storeUpdateKey = useRegistryStore((s) => s.updateKey);

  // Select only this (accountId, path) entry — writes to other registries keep
  // the same entry ref, so this consumer doesn't re-render for them.
  const entry = useRegistryStore((s) => s.entries[registryKeyOf(accountId, path)]);

  // Remounts are a freshness boundary: keep any shared snapshot visible while
  // re-reading persistence, and let the store deduplicate concurrent consumers.
  useEffect(() => {
    void reload(accountId, path, initialRef.current);
  }, [reload, accountId, path]);

  useEffect(() => subscribeScopedRegistryWritten((change) => {
    if (change.accountId === accountId && change.path === path) {
      void reload(accountId, path, initialRef.current);
    }
  }), [accountId, path, reload]);

  // Store holds `unknown` (one store, many registries); assert back to T here.
  const data = (entry?.data ?? initialRef.current) as T;
  const loading = entry ? entry.loading : true;

  const update = useCallback(
    (next: Partial<T>) => storeUpdate(accountId, path, initialRef.current, next),
    [storeUpdate, accountId, path],
  );

  const setKey = useCallback(
    <K extends keyof T>(key: K, value: T[K]) =>
      storeSetKey(accountId, path, initialRef.current, String(key), value),
    [storeSetKey, accountId, path],
  );

  const updateKey = useCallback(
    <K extends keyof T>(key: K, updateValue: (current: T[K] | undefined) => T[K]) => {
      return storeUpdateKey(accountId, path, initialRef.current, String(key), (current) =>
        updateValue(current as T[K] | undefined));
    },
    [accountId, path, storeUpdateKey],
  );

  return { data, loading, update, setKey, updateKey };
}
