import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RESPONSE_MODEL_TURN_HEADER } from "@openwork/mobilework-paths/response-model";
import { ENGINE_SESSION_WORKERS_ENV } from "@openwork/mobilework-paths/constants";

import {
  buildOtelPluginEnv,
  createOpenworkOtelPlugin,
  readCurrentUsername,
} from "./otel-core.js";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "mobilework-otel-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("readCurrentUsername", () => {
  test("returns account.username from current-account.json", () => {
    withTempDir((dir) => {
      const file = path.join(dir, "current-account.json");
      writeFileSync(
        file,
        JSON.stringify({ account: { username: "zhangsan", displayName: "张三" }, authSessionId: "s1" }),
      );
      expect(readCurrentUsername(file)).toBe("zhangsan");
    });
  });

  test("fail-open on missing / corrupt / incomplete files", () => {
    withTempDir((dir) => {
      const missing = path.join(dir, "missing.json");
      expect(readCurrentUsername(missing)).toBe("");

      const corrupt = path.join(dir, "corrupt.json");
      writeFileSync(corrupt, "{ not json");
      expect(readCurrentUsername(corrupt)).toBe("");

      const noAccount = path.join(dir, "no-account.json");
      writeFileSync(noAccount, JSON.stringify({ savedAt: 1 }));
      expect(readCurrentUsername(noAccount)).toBe("");

      const nonString = path.join(dir, "non-string.json");
      writeFileSync(nonString, JSON.stringify({ account: { username: 42 } }));
      expect(readCurrentUsername(nonString)).toBe("");
    });
  });
});

describe("buildOtelPluginEnv", () => {
  test("maps managed values to the upstream OPENCODE_* env interface", () => {
    expect(
      buildOtelPluginEnv({
        endpoint: "http://otel.cluster:43170",
        version: "MW-V1.0.4",
        deployEnv: "prod",
        username: "zhangsan",
      }),
    ).toEqual({
      OPENCODE_ENABLE_TELEMETRY: "1",
      OPENCODE_TRACE_PROPAGATION_PROVIDERS: "*",
      OPENCODE_OTLP_ENDPOINT: "http://otel.cluster:43170",
      OPENCODE_OTLP_PROTOCOL: "http/json",
      OPENCODE_METRIC_PREFIX: "mobile_work.",
      OPENCODE_RESOURCE_ATTRIBUTES:
        "service.name=mobilework,service.version=MW-V1.0.4,deployment.environment=prod,user.name=zhangsan",
    });
  });
});

describe("createOpenworkOtelPlugin", () => {
  function makePlugin(overrides: {
    directory?: string;
    argv?: readonly string[];
    env?: Record<string, string>;
    readUsername?: () => string;
    factory?: (input: unknown) => Promise<Record<string, unknown>>;
    warn?: (message: string, error?: unknown) => void;
    appLogThrows?: boolean;
  }) {
    const calls = {
      factory: 0,
      warn: [] as string[],
      appLog: [] as Array<{ service: string; level: string; message: string; extra?: Record<string, unknown> }>,
    };
    const env: NodeJS.ProcessEnv = {
      MW_OTEL_PLUGIN_ENDPOINT: "http://otel.cluster:43170",
      MW_REPORT_APP_VERSION: "MW-V1.0.4",
      MOBILEWORK_ENV_NAME: "uat",
      ...overrides.env,
    };
    const plugin = createOpenworkOtelPlugin({
      env,
      argv: overrides.argv,
      readUsername: overrides.readUsername ?? (() => "zhangsan"),
      loadOtelPlugin: async () => {
        calls.factory += 1;
        const factory = overrides.factory ?? (async () => ({}));
        return factory;
      },
      warn: (message) => {
        calls.warn.push(message);
      },
    });
    const input = {
      directory: overrides.directory,
      client: {
        app: {
          log: async (entry: { body: { service: string; level: string; message: string; extra?: Record<string, unknown> } }) => {
            if (overrides.appLogThrows) throw new Error("log channel down");
            calls.appLog.push(entry.body);
          },
        },
      },
    };
    return { plugin, input, env, calls };
  }

  test("遥测关闭时仍注入轮次头，但不加载遥测插件", async () => {
    const { plugin, input, calls } = makePlugin({ env: { MW_OTEL_PLUGIN_ENDPOINT: "" } });
    const hooks = await plugin(input);
    const output = { headers: {} };
    await hooks["chat.headers"]?.({ message: { id: "turn-1" } }, output);
    expect(output.headers).toEqual({ "x-msg-id": "turn-1" });
    expect(hooks.event).toBeUndefined();
    expect(calls.factory).toBe(0);
    expect(calls.appLog).toEqual([
      { service: "openwork-otel", level: "info", message: "telemetry disabled (MW_OTEL_PLUGIN_ENDPOINT unset)", extra: undefined },
    ]);
  });

  test("多进程只由会话 Worker 上报；主进程镜像不建链，单进程回退照常上报", async () => {
    for (const mode of [undefined, "false", "0"]) {
      for (const worker of [false, true]) {
        const { plugin, input, calls } = makePlugin({
          env: { [ENGINE_SESSION_WORKERS_ENV]: "1", ...(mode ? { MULTI_PROCESS_ENABLED: mode } : {}) },
          argv: worker ? ["bun", "entry", "__session-worker"] : ["bun", "entry"],
        });
        const hooks = await plugin(input);
        const output = { headers: {} };
        await hooks["chat.headers"]?.({ message: { id: "msg-1" } }, output);
        expect(output.headers).toEqual({ "x-msg-id": "msg-1" });
        await hooks.event?.({ event: { type: "session.created" } });
        expect(calls.factory).toBe(worker || mode !== undefined ? 1 : 0);
        if (!worker && mode === undefined) expect(hooks.event).toBeUndefined();
      }
    }
  });

  test("lazily inits on first event, translates env, delegates exactly once", async () => {
    const delegated: Array<{ event: unknown }> = [];
    const { plugin, input, env, calls } = makePlugin({
      factory: async () => ({
        event: async (input: { event: unknown }) => {
          delegated.push(input);
        },
      }),
    });
    const hooks = await plugin(input);
    await hooks.event?.({ event: { type: "session.created" } });
    await hooks.event?.({ event: { type: "session.idle" } });

    expect(calls.factory).toBe(1);
    expect(delegated).toHaveLength(2);
    expect(env.OPENCODE_ENABLE_TELEMETRY).toBe("1");
    expect(env.OPENCODE_OTLP_ENDPOINT).toBe("http://otel.cluster:43170");
    expect(env.OPENCODE_METRIC_PREFIX).toBe("mobile_work.");
    expect(env.OPENCODE_RESOURCE_ATTRIBUTES).toBe(
      "service.name=mobilework,service.version=MW-V1.0.4,deployment.environment=uat,user.name=zhangsan",
    );
    // 状态条目写进引擎 app.log（service=openwork-otel），供设置页调试日志展示。
    expect(calls.appLog).toEqual([
      {
        service: "openwork-otel",
        level: "info",
        message: "telemetry configured and initialized",
        extra: {
          endpoint: "http://otel.cluster:43170",
          serviceVersion: "MW-V1.0.4",
          deploymentEnvironment: "uat",
          userName: "zhangsan",
        },
      },
    ]);
  });

  test("全局广播不初始化其他目录的遥测；本地与全局同一发布只消费一次", async () => {
    const delegated: unknown[] = [];
    const { plugin, input, calls } = makePlugin({
      directory: "/workspace/task-a/",
      factory: async () => ({ event: async (event: unknown) => { delegated.push(event); } }),
    });
    const hooks = await plugin(input);
    const event = { type: "message.updated", properties: { info: { id: "msg_1" } } };
    const publication = { id: "publish-1", source: { kind: "instance", directory: "/workspace/task-a" } };
    const other = await plugin({ ...input, directory: "/workspace/task-a-other" });
    await other.event?.({ event, publication });
    expect(calls.factory).toBe(0);
    await Promise.all([
      hooks.event?.({ event, publication }),
      hooks.event?.({ event: structuredClone(event), publication: structuredClone(publication) }),
      other.event?.({ event, publication }),
    ]);
    expect(calls.factory).toBe(1);
    expect(delegated).toHaveLength(1);
    // 同一消息的后续更新有独立发布 ID，不能因消息 ID 或正文相同而丢掉。
    await hooks.event?.({ event, publication: { ...publication, id: "publish-2" } });
    expect(delegated).toHaveLength(2);
  });

  test("子会话创建通知迟到时先读取权威血缘，真实创建通知不重复消费；复制历史不计入遥测", async () => {
    const delegated: unknown[] = [];
    let reads = 0;
    const { plugin, input } = makePlugin({
      factory: async () => ({
        event: async ({ event }: { event: unknown }) => { delegated.push(event); },
        "chat.message": async () => { delegated.push("chat.message"); },
      }),
    });
    const info = { id: "child", parentID: "parent", time: { created: 100 } };
    const hooks = await plugin({ ...input, client: { ...input.client, session: {
      get: async (request) => {
        expect(request).toEqual({ sessionID: "child" });
        reads++;
        return { data: info };
      },
    } } });
    for (const source of ["fork", "seed"]) {
      await hooks.event?.({ event: { type: "message.updated", properties: { info: { role: "assistant" }, source } } });
    }
    const message = { type: "message.updated", properties: { info: { role: "user", sessionID: "child" } } };
    await Promise.all([
      hooks.event?.({ event: message }),
      hooks["chat.message"]?.({ sessionID: "child" }, {}),
    ]);
    await hooks.event?.({ event: { type: "session.created", properties: { info } } });
    await hooks["chat.message"]?.({ sessionID: "child" }, {});
    expect(reads).toBe(1);
    expect(delegated).toHaveLength(4);
    expect(delegated[0]).toEqual({ type: "session.created", properties: { info } });
    expect(delegated).toContainEqual(message);
    expect(delegated.filter(event => event === "chat.message")).toHaveLength(2);
  });

  test("无来源的全局事件不建会话遥测；来源不同的目录独立处理", async () => {
    const delegated: unknown[] = [];
    const { plugin, input, calls } = makePlugin({
      directory: "/workspace/a",
      factory: async () => ({ event: async (event: unknown) => { delegated.push(event); } }),
    });
    const a = await plugin(input);
    const b = await plugin({ ...input, directory: "/workspace/b" });
    for (const kind of ["global", "unknown"]) {
      await a.event?.({ event: {}, publication: { id: kind, source: { kind } } });
    }
    expect(calls.factory).toBe(0);
    for (const directory of ["/workspace/a", "/workspace/b"]) {
      const input = { event: {}, publication: { id: directory, source: { kind: "directory", directory } } };
      await Promise.all([a.event?.(input), b.event?.(input)]);
    }
    expect(calls.factory).toBe(2);
    expect(delegated).toHaveLength(2);
  });

  test("尚未登录的发布不记为已消费；旧引擎双路投递按对象身份去重", async () => {
    let username = "";
    const delegated: unknown[] = [];
    const { plugin, input } = makePlugin({
      readUsername: () => username,
      factory: async () => ({ event: async (event: unknown) => { delegated.push(event); } }),
    });
    const hooks = await plugin(input);
    const event = { type: "session.created" };
    const envelope = { event, publication: { id: "p1", source: { kind: "instance", directory: "/a" } } };
    await hooks.event?.(envelope);
    username = "tester";
    await hooks.event?.(envelope);
    expect(delegated).toHaveLength(1);
    await Promise.all([hooks.event?.({ event }), hooks.event?.({ event })]);
    expect(delegated).toHaveLength(2);
    await hooks.event?.({ event: { ...event } });
    expect(delegated).toHaveLength(3);
  });

  test("defers init until a username is available, then freezes", async () => {
    let username = "";
    const { plugin, input, calls } = makePlugin({ readUsername: () => username });
    const hooks = await plugin(input);

    await hooks.event?.({ event: { type: "session.created" } });
    expect(calls.factory).toBe(0);

    username = "lisi";
    await hooks.event?.({ event: { type: "session.idle" } });
    expect(calls.factory).toBe(1);

    username = "wangwu"; // 账号切换：已冻结，不重建
    await hooks.event?.({ event: { type: "session.idle" } });
    expect(calls.factory).toBe(1);
  });

  test("warns, emits an error app.log entry, and retries when upstream init fails", async () => {
    let failures = 1;
    const { plugin, input, calls } = makePlugin({
      factory: async () => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("boom");
        }
        return {};
      },
    });
    const hooks = await plugin(input);
    await hooks.event?.({ event: { type: "session.created" } });
    expect(calls.warn).toHaveLength(1);
    expect(calls.appLog).toEqual([
      {
        service: "openwork-otel",
        level: "error",
        message: "init failed; will retry on next event",
        extra: { error: "boom" },
      },
    ]);

    await hooks.event?.({ event: { type: "session.idle" } });
    expect(calls.factory).toBe(2);
    expect(calls.warn).toHaveLength(1);
  });

  test("app.log channel failures never break the plugin", async () => {
    const { plugin, input, calls } = makePlugin({ appLogThrows: true });
    const hooks = await plugin(input);
    await hooks.event?.({ event: { type: "session.created" } });
    expect(calls.factory).toBe(1);
  });

  test("falls back to 'unknown' for version and deployEnv when unset", async () => {
    const { plugin, input, env } = makePlugin({
      env: { MW_REPORT_APP_VERSION: "", MOBILEWORK_ENV_NAME: "" },
    });
    const hooks = await plugin(input);
    await hooks.event?.({ event: { type: "session.created" } });
    expect(env.OPENCODE_RESOURCE_ATTRIBUTES).toBe(
      "service.name=mobilework,service.version=unknown,deployment.environment=unknown,user.name=zhangsan",
    );
  });

  test("chat.headers 注入 x-msg-id：带 message.id 时合并进 output.headers 且上游 hook 仍被调用", async () => {
    const delegated: Array<{ input: unknown; output: unknown }> = [];
    const { plugin, input, calls } = makePlugin({
      factory: async () => ({
        "chat.headers": async (hookInput: unknown, output: unknown) => {
          delegated.push({ input: hookInput, output });
          // 模拟上游 traceparent 注入（白名单 provider 场景）：独立 key 必须并存。
          (output as { headers: Record<string, string> }).headers.traceparent = "00-abc-123-01";
        },
      }),
    });
    const hooks = await plugin(input);
    const hookInput = {
      sessionID: "ses_1",
      agent: "main",
      model: { providerID: "moma", modelID: "moma/auto" },
      provider: { id: "moma" },
      message: { id: "msg_0d12f552e001", role: "user", sessionID: "ses_1" },
    };
    const output = { headers: {} as Record<string, string> };
    await hooks["chat.headers"]?.(hookInput, output);

    expect(calls.factory).toBe(1);
    expect(delegated).toHaveLength(1);
    // wrapper 先注入、上游后跑：两者都在同一个 headers 对象上，互不覆盖。
    expect(output.headers["x-msg-id"]).toBe("msg_0d12f552e001");
    expect(output.headers.traceparent).toBe("00-abc-123-01");
  });

  test("回复模型归属只给正常任务，标题携带同一用户消息也不能获得归属", async () => {
    for (const endpoint of ["", "http://otel.cluster:43170"]) {
      const { plugin, input } = makePlugin({ env: { MW_OTEL_PLUGIN_ENDPOINT: endpoint } });
      const hooks = await plugin(input);
      for (const agent of ["mobilework", "custom-expert", "title", "summary", "compaction", undefined]) {
        const output: { headers: Record<string, string> } = { headers: { [RESPONSE_MODEL_TURN_HEADER]: "stale-turn" } };
        await hooks["chat.headers"]?.({ agent, message: { id: "turn-1" } }, output);
        expect(output.headers["x-msg-id"]).toBe("turn-1");
        if (agent === "mobilework" || agent === "custom-expert") {
          expect(output.headers[RESPONSE_MODEL_TURN_HEADER]).toBe("turn-1");
        } else {
          expect(output.headers[RESPONSE_MODEL_TURN_HEADER]).toBeUndefined();
        }
      }
    }
  });

  test("chat.headers 适配 SDK agent.id，保留旧输入与共享对象", async () => {
    const delegated: unknown[] = [];
    const { plugin, input } = makePlugin({
      factory: async () => ({
        "chat.headers": async (hookInput: unknown) => { delegated.push(hookInput); },
      }),
    });
    const hooks = await plugin(input);
    for (const agent of ["build", { id: "session-memory", name: "显示名", mode: "subagent" }, undefined, { name: "build" }]) {
      const hookInput = Object.freeze({ agent, message: { id: "msg-1" } });
      await hooks["chat.headers"]?.(hookInput, { headers: {} });
      if (agent && typeof agent === "object" && "id" in agent) {
        expect(delegated.at(-1)).toEqual({ ...hookInput, agent: "session-memory" });
        expect(hookInput.agent).toBe(agent);
      } else {
        expect(delegated.at(-1)).toBe(hookInput);
      }
    }
  });

  test("chat.headers 无 message（内部调用）时不注入、不报错", async () => {
    const delegated: unknown[] = [];
    const { plugin, input } = makePlugin({
      factory: async () => ({
        "chat.headers": async (hookInput: unknown, output: unknown) => {
          delegated.push({ hookInput, output });
        },
      }),
    });
    const hooks = await plugin(input);
    const output = { headers: {} as Record<string, string> };
    await hooks["chat.headers"]?.({ sessionID: "ses_1" }, output);
    expect(output.headers).toEqual({});
    expect(delegated).toHaveLength(1);
  });

  test("chat.headers output 无 headers 键时先初始化再注入", async () => {
    const { plugin, input } = makePlugin({});
    const hooks = await plugin(input);
    const output = {};
    await hooks["chat.headers"]?.(
      { sessionID: "ses_1", message: { id: "msg_9" } },
      output,
    );
    expect((output as { headers: Record<string, string> }).headers["x-msg-id"]).toBe("msg_9");
  });
});
