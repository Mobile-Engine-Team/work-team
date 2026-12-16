import * as React from "react";

/** 视图布尔状态与行 DOM 分离：滚出视窗不丢展开态，列表卸载时整体释放。 */
export function createMessageViewState() {
  const values = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  return {
    get: (key: string, initial: boolean) => values.get(key) ?? initial,
    set(key: string, value: boolean) {
      if (values.get(key) === value) return;
      values.set(key, value);
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const MessageViewStateContext = React.createContext<ReturnType<typeof createMessageViewState> | null>(null);
const noSubscription = () => () => {};

export function useMessageViewBoolean(key: string, initial = false): [boolean, React.Dispatch<React.SetStateAction<boolean>>] {
  const store = React.useContext(MessageViewStateContext);
  const [local, setLocal] = React.useState(initial);
  const read = React.useCallback(() => store ? store.get(key, initial) : local, [store, key, initial, local]);
  const value = React.useSyncExternalStore(store?.subscribe ?? noSubscription, read, read);
  const set = React.useCallback<React.Dispatch<React.SetStateAction<boolean>>>(next => {
    if (!store) { setLocal(next); return; }
    store.set(key, typeof next === "function" ? next(store.get(key, initial)) : next);
  }, [store, key, initial]);
  return [value, set];
}
