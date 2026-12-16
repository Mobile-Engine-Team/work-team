/**
 * SDK 在 fetch 返回后才读取正文；资格检查必须覆盖整个公共调用。
 * 只包装客户端及其端点方法，返回的数据和流保持原样。
 */
export function qualifyClient<T extends object>(client: T, assertCurrent: () => void, asynchronous = false): T {
  const proxies = new WeakMap<object, object>();
  const handler: ProxyHandler<object> = {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          try { assertCurrent(); }
          catch (error) { if (asynchronous) return Promise.reject(error); throw error; }
          const result: unknown = Reflect.apply(value, target, args);
          if (result instanceof Promise) {
            return result.then(
              (resolved) => { assertCurrent(); return resolved; },
              (error: unknown) => { assertCurrent(); throw error; },
            );
          }
          assertCurrent();
          return result;
        };
      }
      if (value !== null && typeof value === "object") {
        let proxy = proxies.get(value);
        if (!proxy) {
          proxy = new Proxy(value, handler);
          proxies.set(value, proxy);
        }
        return proxy;
      }
      return value;
    },
  };
  return new Proxy<T>(client, handler);
}
