import { describe, expect, test } from "bun:test";

import type { ManagedOpencodeServer } from "./managed-opencode.js";
import {
  applyManagedOpencodeConnection,
  createManagedOpencodeSupervisor,
} from "./managed-opencode-supervisor.js";
import type { ServerConfig } from "./types.js";

/** 可控假时钟：把重拉退避从真实等待变成确定性推进。 */
function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const entries: Array<{ id: number; at: number; fn: () => void }> = [];
  return {
    now: () => now,
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        entries.push({ id, at: now + ms, fn });
        return id;
      },
      clearTimeout: (handle: unknown) => {
        const index = entries.findIndex((entry) => entry.id === handle);
        if (index >= 0) entries.splice(index, 1);
      },
    },
    pendingDelays: () =>
      entries
        .slice()
        .sort((left, right) => left.at - right.at)
        .map((entry) => entry.at - now),
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        entries.sort((left, right) => left.at - right.at);
        const next = entries.find((entry) => entry.at <= target);
        if (!next) break;
        entries.splice(entries.indexOf(next), 1);
        now = next.at;
        next.fn();
        await flushAsync();
      }
      now = target;
      await flushAsync();
    },
  };
}

/** 冲干净 spawn/onEngineReady 这类 await 链上的微任务。 */
async function flushAsync(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** 手动放行的闸门：让「重拉还在飞」的中间态在测试里可控。 */
function createGate(): { promise: Promise<void>; release: () => void } {
  let release: (() => void) | null = null;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    release: () => {
      release?.();
    },
  };
}

type FakeEngine = {
  server: ManagedOpencodeServer;
  exitUnexpectedly: () => void;
  closed: () => boolean;
};

function createFakeEngine(url: string): FakeEngine {
  const listeners = new Set<() => void>();
  let closed = false;
  return {
    server: {
      url,
      username: `user-${url}`,
      password: `pass-${url}`,
      pid: 1,
      execution: { command: "fake-opencode", args: [], cwd: "/tmp", env: [], diagnostics: [] },
      onUnexpectedExit(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async close() {
        closed = true;
        listeners.clear();
      },
    },
    exitUnexpectedly() {
      for (const listener of [...listeners]) listener();
    },
    closed: () => closed,
  };
}

describe("managed OpenCode supervisor", () => {
  test("手动重启加入正在进行的自动恢复时，共享真实失败", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    const next = Promise.withResolvers<ManagedOpencodeServer>();
    let starts = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: () => ++starts === 1 ? Promise.resolve(engine.server) : next.promise,
      onEngineReady: () => {}, timers: clock.timers, log: () => {},
    });
    await supervisor.start();
    engine.exitUnexpectedly();
    await clock.advance(1000);
    const manual = supervisor.restartNow().catch((error: unknown) => error);
    next.reject(new Error("创建失败"));
    expect(await manual).toMatchObject({ message: "创建失败" });
    expect(supervisor.lastError()).toBe("创建失败");
    expect(starts).toBe(2);
    await supervisor.stop();
  });

  test("停止失败后拒绝无操作重启，并保留旧实例供继续清理", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    const close = engine.server.close;
    engine.server.close = async () => { throw new Error("关闭失败"); };
    const supervisor = createManagedOpencodeSupervisor({ spawn: async () => engine.server,
      onEngineReady: () => {}, timers: clock.timers, log: () => {} });
    await supervisor.start();
    await expect(supervisor.stop()).rejects.toThrow("关闭失败");
    await expect(supervisor.restartNow()).rejects.toThrow("stopped");
    expect(supervisor.current()).toBe(engine.server);
    engine.server.close = close;
    await supervisor.stop();
    expect(supervisor.current()).toBeNull();
  });

  test("adopts the first engine as ready and hands it to onEngineReady", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    const ready: string[] = [];
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => engine.server,
      onEngineReady: (server) => {
        ready.push(server.url);
      },
      timers: clock.timers,
    });

    await supervisor.start();
    expect(supervisor.availability()).toBe("ready");
    expect(supervisor.current()?.url).toBe(engine.server.url);
    expect(ready).toEqual([engine.server.url]);
  });

  test("restarts after an unexpected exit and returns to ready", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const second = createFakeEngine("http://127.0.0.1:2");
    const engines = [first, second];
    let spawnCount = 0;
    const ready: string[] = [];
    const down: Array<{ attempt: number; nextRetryInMs: number }> = [];
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => engines[spawnCount++].server,
      onEngineReady: (server) => {
        ready.push(server.url);
      },
      onEngineDown: (details) => {
        down.push({ attempt: details.attempt, nextRetryInMs: details.nextRetryInMs });
      },
      timers: clock.timers,
    });

    await supervisor.start();
    first.exitUnexpectedly();
    expect(supervisor.availability()).toBe("restarting");
    expect(down).toEqual([{ attempt: 1, nextRetryInMs: 1_000 }]);
    expect(spawnCount).toBe(1);

    await clock.advance(999);
    expect(spawnCount).toBe(1);
    await clock.advance(1);
    expect(spawnCount).toBe(2);
    expect(supervisor.availability()).toBe("ready");
    expect(supervisor.current()?.url).toBe(second.server.url);
    expect(ready).toEqual([first.server.url, second.server.url]);
  });

  test("does not restart after stop(), even if a stale exit event arrives", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => {
        spawnCount += 1;
        return engine.server;
      },
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    await supervisor.stop();
    engine.exitUnexpectedly();
    await clock.advance(60_000);

    expect(spawnCount).toBe(1);
    expect(engine.closed()).toBe(true);
    expect(supervisor.current()).toBeNull();
  });

  test("gives up after maxRestartAttempts and stops scheduling", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    const attempts: number[] = [];
    const gaveUp: Array<{ attempts: number }> = [];
    let spawnImpl: () => Promise<ManagedOpencodeServer> = async () => engine.server;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: () => {
        attempts.push(clock.now());
        return spawnImpl();
      },
      onEngineReady: () => {},
      onEngineGaveUp: (details) => {
        gaveUp.push({ attempts: details.attempts });
      },
      timers: clock.timers,
    });

    await supervisor.start();
    spawnImpl = async () => {
      throw new Error("engine failed to boot");
    };
    engine.exitUnexpectedly();

    await clock.advance(120_000);

    // 首次启动 + 5 次重拉（1/2/4/8/16s），之后进入 down 不再排期。
    expect(attempts).toEqual([0, 1_000, 3_000, 7_000, 15_000, 31_000]);
    expect(supervisor.availability()).toBe("down");
    expect(clock.pendingDelays()).toEqual([]);
    expect(gaveUp).toEqual([{ attempts: 5 }]);
    expect(supervisor.attempts()).toEqual({ used: 5, max: 5 });
    expect(supervisor.lastError()).toBe("engine failed to boot");
  });

  test("falls back to the steady heartbeat when the cap is raised", async () => {
    const clock = createFakeClock();
    const engine = createFakeEngine("http://127.0.0.1:1");
    const attempts: number[] = [];
    let spawnImpl: () => Promise<ManagedOpencodeServer> = async () => engine.server;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: () => {
        attempts.push(clock.now());
        return spawnImpl();
      },
      onEngineReady: () => {},
      maxRestartAttempts: 8,
      timers: clock.timers,
    });

    await supervisor.start();
    spawnImpl = async () => {
      throw new Error("engine failed to boot");
    };
    engine.exitUnexpectedly();
    await clock.advance(200_000);

    // 突发档用尽后转 30s 稳态心跳，直到第 8 次用尽才 down。
    expect(attempts).toEqual([
      0, 1_000, 3_000, 7_000, 15_000, 31_000, 61_000, 91_000, 121_000,
    ]);
    expect(supervisor.availability()).toBe("down");
  });

  test("counts a start-then-crash loop toward the cap", async () => {
    const clock = createFakeClock();
    const engines = Array.from({ length: 8 }, (_, index) =>
      createFakeEngine(`http://127.0.0.1:${index + 1}`),
    );
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => engines[spawnCount++].server,
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    // 每台都在「证明健康」之前就崩：计数必须继续累加，否则上限永不触发。
    for (const delayMs of [1_000, 2_000, 4_000, 8_000, 16_000]) {
      engines[spawnCount - 1].exitUnexpectedly();
      await clock.advance(delayMs);
    }
    expect(spawnCount).toBe(6);
    expect(supervisor.availability()).toBe("ready");

    engines[spawnCount - 1].exitUnexpectedly();
    await clock.advance(300_000);

    // 第 6 次崩溃时 5 次预算已用尽 → down，不再拉起第 7 台。
    expect(spawnCount).toBe(6);
    expect(supervisor.availability()).toBe("down");
    expect(clock.pendingDelays()).toEqual([]);
  });

  test("resets the cap only after the engine proves healthy", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const second = createFakeEngine("http://127.0.0.1:2");
    const spawnTimes: number[] = [];
    const engines = [first, second];
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => {
        spawnTimes.push(clock.now());
        return engines[spawnCount++].server;
      },
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    // 连续 ready 满 60s：证明健康 → 本轮计数归零。
    await clock.advance(60_000);
    first.exitUnexpectedly();
    await clock.advance(1_000);

    // 归零后的第一次重拉用的是最快档 1s，而不是继续加档。
    expect(spawnTimes).toEqual([0, 61_000]);
    expect(supervisor.attempts().used).toBe(1);
    expect(supervisor.availability()).toBe("ready");
  });

  test("manual restart clears the counter and recovers from down", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const recovered = createFakeEngine("http://127.0.0.1:2");
    let spawnImpl: () => Promise<ManagedOpencodeServer> = async () => first.server;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: () => spawnImpl(),
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    spawnImpl = async () => {
      throw new Error("engine failed to boot");
    };
    first.exitUnexpectedly();
    await clock.advance(120_000);
    expect(supervisor.availability()).toBe("down");

    spawnImpl = async () => recovered.server;
    await supervisor.restartNow();

    expect(supervisor.availability()).toBe("ready");
    expect(supervisor.current()?.url).toBe(recovered.server.url);
    // 手动重启后重新享有完整重试预算。
    expect(supervisor.attempts()).toEqual({ used: 0, max: 5 });
    expect(supervisor.lastError()).toBeNull();
  });

  test("manual restart replaces a live engine and stays single-flight", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const second = createFakeEngine("http://127.0.0.1:2");
    const gate = createGate();
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => {
        spawnCount += 1;
        if (spawnCount === 1) return first.server;
        await gate.promise;
        return second.server;
      },
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    const firstRestart = supervisor.restartNow();
    // 连点：第二次必须复用同一在飞重拉，而不是并发拉起两台。
    const secondRestart = supervisor.restartNow();
    gate.release();
    await Promise.all([firstRestart, secondRestart]);

    expect(spawnCount).toBe(2);
    expect(first.closed()).toBe(true);
    expect(supervisor.current()?.url).toBe(second.server.url);
    expect(supervisor.availability()).toBe("ready");
  });

  test("single-flights restarts when exits repeat while a spawn is in flight", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const second = createFakeEngine("http://127.0.0.1:2");
    const secondGate = createGate();
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => {
        spawnCount += 1;
        if (spawnCount === 1) return first.server;
        await secondGate.promise;
        return second.server;
      },
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    first.exitUnexpectedly();
    first.exitUnexpectedly();
    first.exitUnexpectedly();
    await clock.advance(1_000);
    expect(spawnCount).toBe(2);

    secondGate.release();
    await flushAsync();
    expect(supervisor.availability()).toBe("ready");
    expect(spawnCount).toBe(2);
  });

  test("a restarted engine is watched too, and the retired engine is detached", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const second = createFakeEngine("http://127.0.0.1:2");
    const third = createFakeEngine("http://127.0.0.1:3");
    const engines = [first, second, third];
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => engines[spawnCount++].server,
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    first.exitUnexpectedly();
    await clock.advance(1_000);
    expect(spawnCount).toBe(2);

    // 已退役实例再发退出事件不得触发第三次重拉。
    first.exitUnexpectedly();
    await clock.advance(60_000);
    expect(spawnCount).toBe(2);

    // 新实例的退出照常触发重拉。
    second.exitUnexpectedly();
    await clock.advance(1_000);
    expect(spawnCount).toBe(3);
    expect(supervisor.current()?.url).toBe(third.server.url);
  });

  test("closes an engine that finishes spawning after stop()", async () => {
    const clock = createFakeClock();
    const first = createFakeEngine("http://127.0.0.1:1");
    const late = createFakeEngine("http://127.0.0.1:2");
    const lateGate = createGate();
    let spawnCount = 0;
    const supervisor = createManagedOpencodeSupervisor({
      spawn: async () => {
        spawnCount += 1;
        if (spawnCount === 1) return first.server;
        await lateGate.promise;
        return late.server;
      },
      onEngineReady: () => {},
      timers: clock.timers,
    });

    await supervisor.start();
    first.exitUnexpectedly();
    await clock.advance(1_000);
    const stopping = supervisor.stop();
    lateGate.release();
    await flushAsync();
    await stopping;

    expect(late.closed()).toBe(true);
    expect(supervisor.current()).toBeNull();
  });
});

describe("applyManagedOpencodeConnection", () => {
  function createConfig(): ServerConfig {
    return {
      host: "127.0.0.1",
      port: 8787,
      token: "t",
      hostToken: "h",
      corsOrigins: ["*"],
      workspaces: [
        {
          id: "ws_local",
          name: "Local",
          path: "/tmp/ws-local",
          preset: "starter",
          workspaceType: "local",
          baseUrl: "http://127.0.0.1:1111",
          opencodeUsername: "stale-user",
          opencodePassword: "stale-pass",
        },
        {
          id: "ws_remote",
          name: "Remote",
          path: "/tmp/ws-remote",
          preset: "remote",
          workspaceType: "remote",
          baseUrl: "http://remote.example:2222",
          opencodeUsername: "remote-user",
          opencodePassword: "remote-pass",
        },
      ],
      authorizedRoots: ["/tmp/ws-local", "/tmp/ws-remote"],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
  }

  test("overwrites local workspaces and config-level engine fields on every spawn", () => {
    const config = createConfig();
    const engine = createFakeEngine("http://127.0.0.1:3333");

    applyManagedOpencodeConnection(config, engine.server);

    expect(config.opencodeBaseUrl).toBe("http://127.0.0.1:3333");
    expect(config.opencodeUsername).toBe(engine.server.username);
    expect(config.opencodePassword).toBe(engine.server.password);
    const local = config.workspaces[0];
    expect(local.baseUrl).toBe("http://127.0.0.1:3333");
    expect(local.opencodeUsername).toBe(engine.server.username);
    expect(local.opencodePassword).toBe(engine.server.password);
    expect(local.directory).toBe(local.path);
  });

  test("keeps a remote workspace's own engine untouched", () => {
    const config = createConfig();
    const engine = createFakeEngine("http://127.0.0.1:3333");

    applyManagedOpencodeConnection(config, engine.server);

    const remote = config.workspaces[1];
    expect(remote.baseUrl).toBe("http://remote.example:2222");
    expect(remote.opencodeUsername).toBe("remote-user");
    expect(remote.opencodePassword).toBe("remote-pass");
  });

  test("re-applying after a restart replaces the stale local engine address", () => {
    const config = createConfig();
    const first = createFakeEngine("http://127.0.0.1:3333");
    const second = createFakeEngine("http://127.0.0.1:4444");

    applyManagedOpencodeConnection(config, first.server);
    applyManagedOpencodeConnection(config, second.server);

    expect(config.opencodeBaseUrl).toBe("http://127.0.0.1:4444");
    expect(config.workspaces[0].baseUrl).toBe("http://127.0.0.1:4444");
    expect(config.workspaces[0].opencodeUsername).toBe(second.server.username);
  });
});
