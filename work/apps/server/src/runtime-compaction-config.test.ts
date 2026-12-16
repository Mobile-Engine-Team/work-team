import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildOpenworkRuntimeConfigObject } from "./openwork-runtime-config.js";
import {
  readRuntimeOpencodeConfig,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import type { ServerConfig } from "./types.js";

const WORKSPACE_ID = "ws_compaction_budget";

function serverConfig(root: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    corsOrigins: [],
    workspaces: [
      { id: WORKSPACE_ID, name: "Test", path: root, preset: "starter", workspaceType: "local" },
    ],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  } satisfies ServerConfig;
}

async function withWorkspace(run: (config: ServerConfig) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "mw-compaction-config-"));
  const previousDb = process.env.MOBILEWORK_RUNTIME_DB;
  process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  try {
    await run(serverConfig(root));
  } finally {
    if (previousDb === undefined) delete process.env.MOBILEWORK_RUNTIME_DB;
    else process.env.MOBILEWORK_RUNTIME_DB = previousDb;
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * 压缩预算与压缩链路插件的注入契约。
 *
 * 预算值本身的来历见 openwork-runtime-config.ts 的 MOBILEWORK_COMPACTION 注释：
 * 0.16 × 125_000（DeepSeek Harness 的 retainRatio × 默认模型声明窗口）。这里写死期望值，
 * 改动时要在测试里显式承认。
 */
describe("compaction 预算注入", () => {
  test("默认注入 preserve_recent_tokens = 20000", async () => {
    const config = await buildOpenworkRuntimeConfigObject();
    expect(config.compaction).toEqual({ preserve_recent_tokens: 20_000 });
  });

  test("不设 prune / reserved：阶段 1 在表层做，触发线折在 limit.input 里", async () => {
    const config = await buildOpenworkRuntimeConfigObject();
    const compaction = config.compaction as Record<string, unknown>;
    expect(compaction.prune).toBeUndefined();
    expect(compaction.reserved).toBeUndefined();
    expect(compaction.auto).toBeUndefined();
  });
});

describe("用户显式 compaction 配置优先", () => {
  test("运行时配置里的 compaction 不被 MobileWork 默认值覆盖", async () => {
    await withWorkspace(async (config) => {
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        compaction: { preserve_recent_tokens: 4_000, tail_turns: 6 },
      }));
      const built = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
      expect(built.compaction).toEqual({ preserve_recent_tokens: 4_000, tail_turns: 6 });
    });
  });

  test("compaction 在归一化白名单里（否则上面那条优先级是死代码）", async () => {
    await withWorkspace(async (config) => {
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        compaction: { prune: true, reserved: 1_000 },
      }));
      const stored = await readRuntimeOpencodeConfig(config, WORKSPACE_ID);
      expect(stored.compaction).toEqual({ prune: true, reserved: 1_000 });
    });
  });

  test("类型不对的键被丢掉；全丢完等于没配，回落 MobileWork 默认", async () => {
    await withWorkspace(async (config) => {
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        // 故意写错类型：normalizeCompaction 应当整段丢掉。
        compaction: { preserve_recent_tokens: "many", tail_turns: -1 } as unknown as {
          preserve_recent_tokens?: number;
        },
      }));
      const stored = await readRuntimeOpencodeConfig(config, WORKSPACE_ID);
      expect(stored.compaction).toBeUndefined();
      const built = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
      expect(built.compaction).toEqual({ preserve_recent_tokens: 20_000 });
    });
  });
});

describe("压缩链路插件注入", () => {
  test("阶段 1 剪枝与阶段 2 检查点都在 plugin 列表里，且排在 MAF 之后", async () => {
    const config = await buildOpenworkRuntimeConfigObject();
    const plugins = config.plugin as string[];
    const indexOf = (name: string) => plugins.findIndex((entry) => entry.includes(name));

    expect(indexOf("mobilework-compaction-pruner")).toBeGreaterThan(-1);
    expect(indexOf("mobilework-compaction-checkpoint")).toBeGreaterThan(-1);
    // MAF 合规闸门必须最先执行（既定口径），压缩链路插件在其后。
    expect(indexOf("maf-shield")).toBe(0);
    expect(indexOf("mobilework-compaction-pruner")).toBeGreaterThan(indexOf("maf-shield"));
    expect(indexOf("mobilework-compaction-checkpoint")).toBeGreaterThan(indexOf("maf-shield"));
  });
});
