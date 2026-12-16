/**
 * bun 测试环境的 window / localStorage mock 助手(SSOT)。
 *
 * 背景:bun 没有浏览器 window;各测试文件曾用两种互不兼容的方式 mock——
 * `Object.defineProperty(globalThis, "window", { configurable: true, value })`
 * (writable 缺省 false,window 被定成只读)与裸赋值 `globalThis.window = …`
 * (在只读 window 上抛 TypeError)。同一 bun 进程里按文件顺序先后执行时,
 * 后者必炸(maf 系列测试在全量运行中的批量失败即此根因)。
 *
 * 这里统一用 defineProperty 且显式 writable: true(支持同文件 beforeEach
 * 重复安装),并返回 restore 句柄按描述符精确还原(原来没有该全局就删除,
 * 避免跨文件污染)。
 */

type GlobalKey = "window" | "localStorage" | "sessionStorage";

export interface MockHandle {
  restore: () => void;
}

function saveDescriptor(key: GlobalKey): PropertyDescriptor | undefined {
  return Object.getOwnPropertyDescriptor(globalThis, key);
}

function restoreDescriptor(key: GlobalKey, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor);
  } else {
    Reflect.deleteProperty(globalThis, key);
  }
}

function defineGlobal(key: GlobalKey, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

/** 内存版 Storage(getItem/setItem/removeItem/clear/key/length 最小实现)。 */
export function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => {
      data.clear();
    },
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

/** 安装整个 window 替身(如 { localStorage } / { dispatchEvent } / { confirm })。 */
export function installWindowMock(value: Record<string, unknown>): MockHandle {
  const windowDescriptor = saveDescriptor("window");
  defineGlobal("window", value);
  return {
    restore: () => restoreDescriptor("window", windowDescriptor),
  };
}

export interface LocalStorageMockHandle extends MockHandle {
  storage: Storage;
}

export type MobileWorkBridgeInvoke = (action: string, payload?: unknown) => Promise<unknown>;

/**
 * 安装 window.__MOBILEWORK__ 桥(mobilework-client 的 IPC 通道,mobilework-client.ts
 * bridge() 逐调用读取):需要 fake IPC 时用本助手按测试安装/还原,代替
 * mock.module(mobilework-client) —— 后者是进程级遮蔽,会泄漏到随后加载的测试文件。
 */
export function installBridgeMock(
  invoke: MobileWorkBridgeInvoke,
  extraWindowProps: Record<string, unknown> = {},
): MockHandle {
  return installWindowMock({
    __MOBILEWORK__: { invoke },
    ...extraWindowProps,
  });
}

/**
 * 安装 localStorage 替身:同时定义 window.localStorage 与裸 globalThis.localStorage
 * (被测代码两种读法都有),返回 storage 本体(便于直接断言内容)与 restore 句柄。
 * extraWindowProps 可并入 window 的其他键(如 dispatchEvent / confirm)。
 */
export function installLocalStorageMock(
  extraWindowProps: Record<string, unknown> = {},
): LocalStorageMockHandle {
  const storage = createMemoryStorage();
  const windowHandle = installWindowMock({ localStorage: storage, ...extraWindowProps });
  const localStorageDescriptor = saveDescriptor("localStorage");
  defineGlobal("localStorage", storage);
  return {
    storage,
    restore: () => {
      restoreDescriptor("localStorage", localStorageDescriptor);
      windowHandle.restore();
    },
  };
}
