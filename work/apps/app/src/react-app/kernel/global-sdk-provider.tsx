/** @jsxImportSource react */
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  createOpencodeClient,
  type Event,
} from "@opencode-ai/sdk/v2/client";

import { startGlobalEventStream } from "./global-event-stream";
import { usePlatform } from "./platform";
import { useServer } from "./server-provider";
import { createClient } from "../../app/lib/opencode";
import { isDesktopRuntime } from "../../app/utils";
import { executionIdentitySignal, executionEngineSignal } from "../../app/lib/execution-identity";

type OpencodeClient = ReturnType<typeof createOpencodeClient>;

type Listener = (payload: Event) => void;

export type GlobalEventEmitter = {
  on: (channel: string, listener: Listener) => () => void;
  off: (channel: string, listener: Listener) => void;
  emit: (channel: string, payload: Event) => void;
};

function createEmitter(): GlobalEventEmitter {
  const listeners = new Map<string, Set<Listener>>();
  return {
    on(channel, listener) {
      let bucket = listeners.get(channel);
      if (!bucket) {
        bucket = new Set();
        listeners.set(channel, bucket);
      }
      bucket.add(listener);
      return () => this.off(channel, listener);
    },
    off(channel, listener) {
      const bucket = listeners.get(channel);
      if (!bucket) return;
      bucket.delete(listener);
      if (bucket.size === 0) listeners.delete(channel);
    },
    emit(channel, payload) {
      const bucket = listeners.get(channel);
      if (!bucket) return;
      for (const listener of bucket) listener(payload);
    },
  };
}

type GlobalSDKContextValue = {
  url: string;
  client: OpencodeClient;
  event: GlobalEventEmitter;
};

const GlobalSDKContext = createContext<GlobalSDKContextValue | undefined>(
  undefined,
);

type GlobalSDKProviderProps = {
  children: ReactNode;
};

export function GlobalSDKProvider({ children }: GlobalSDKProviderProps) {
  const server = useServer();
  const platform = usePlatform();
  const emitterRef = useRef<GlobalEventEmitter | null>(null);
  if (!emitterRef.current) {
    emitterRef.current = createEmitter();
  }
  const emitter = emitterRef.current;

  const token = server.token;
  const headers =
    token && server.url.includes("/opencode")
      ? { Authorization: `Bearer ${token}` }
      : undefined;

  const client = useMemo<OpencodeClient>(() =>
    isDesktopRuntime() ? createClient(server.url, undefined, { mode: "openwork", token }) : createOpencodeClient({
      baseUrl: server.url,
      headers,
      fetch: platform.fetch,
      throwOnError: true,
    }),
    [platform.fetch, server.url, token, server.connectionKey],
  );

  useEffect(() => {
    const baseUrl = server.url;
    const isHealthy = server.healthy === true;
    if (!baseUrl || !isHealthy) return;
    const lifetime = AbortSignal.any([executionIdentitySignal(), executionEngineSignal()]);

    // 订阅 + 断流重连循环收在 global-event-stream(注入式纯模块,见模块头注释),
    // 这里只留接线:订阅工厂 + 真实定时器/时钟 + 事件落进 emitter。
    // 绑定语义:subscribe(undefined) 不带 directory,经服务端裸 /opencode 挂载
    // 代理到「订阅那一刻的服务端 active 工作区」(config.workspaces[0]),不随
    // 渲染层选中的工作区换绑;事件经代理后不带 directory,全部落在 "global"
    // channel。完整语义与下游 listener 守则见 global-event-stream.ts 头注。
    const stream = startGlobalEventStream(
      {
        subscribe: (signal) => {
          const eventClient = isDesktopRuntime() ? client : createOpencodeClient({
            baseUrl,
            headers,
            signal,
            fetch: platform.fetch,
          });
          return eventClient.event
            .subscribe(undefined, { signal })
            .then((subscription) => ({
              stream: subscription.stream as AsyncIterable<unknown>,
            }));
        },
        setTimeout: (handler, timeoutMs) => setTimeout(handler, timeoutMs),
        clearTimeout: (handle) => clearTimeout(handle),
        now: () => Date.now(),
      },
      (directory, payload) => { if (!lifetime.aborted) emitter.emit(directory, payload); },
    );

    const dispose = () => stream.dispose();
    lifetime.addEventListener("abort", dispose, { once: true });
    return () => { lifetime.removeEventListener("abort", dispose); stream.dispose(); };
  }, [client, emitter, platform.fetch, server.healthy, server.url, token]);

  const value = useMemo<GlobalSDKContextValue>(
    () => ({
      url: server.url,
      client,
      event: emitter,
    }),
    [client, emitter, server.url],
  );

  return (
    <GlobalSDKContext.Provider value={value}>{children}</GlobalSDKContext.Provider>
  );
}

export function useGlobalSDK(): GlobalSDKContextValue {
  const context = use(GlobalSDKContext);
  if (!context) {
    throw new Error("Global SDK context is missing");
  }
  return context;
}

/**
 * Non-throwing variant: returns null when the SDK provider is not mounted
 * (e.g. on /login, before sign-in). Use in always-mounted background hooks
 * that must tolerate the signed-out shell.
 */
export function useGlobalSDKOptional(): GlobalSDKContextValue | null {
  return use(GlobalSDKContext) ?? null;
}
