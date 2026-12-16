import { describe, expect, mock, test } from "bun:test";

import type { ServerConfig, WorkspaceInfo } from "./types.js";
import {
  readOpencodeActivityAtDirectory,
  readWorkspaceActivitySummary,
  workspaceHasBusySessions,
  type OpencodeActivityClient,
  type OpencodeActivityClientFactory,
  type SessionSubdirectoryResolver,
} from "./workspace-activity-reader.js";
import { markOpencodeDirectoryTouched } from "./opencode-touched-directories.js";

// ---------------------------------------------------------------------------
// 辅助：mock 工厂与 client
// ---------------------------------------------------------------------------

function mockClient(
  overrides?: Partial<OpencodeActivityClient>,
): OpencodeActivityClient {
  return {
    session: {
      status: overrides?.session?.status ?? mock(() =>
        Promise.resolve({ data: {}, error: undefined, response: new Response() }),
      ),
    },
    permission: {
      list: overrides?.permission?.list ?? mock(() =>
        Promise.resolve({ data: [], error: undefined, response: new Response() }),
      ),
    },
    question: {
      list: overrides?.question?.list ?? mock(() =>
        Promise.resolve({ data: [], error: undefined, response: new Response() }),
      ),
    },
  };
}

function makeFactory(client: OpencodeActivityClient): OpencodeActivityClientFactory {
  return () => client;
}

function config(): ServerConfig {
  return { hostToken: "test", openworkToken: "test" } as unknown as ServerConfig;
}

function workspace(overrides?: Partial<WorkspaceInfo>): WorkspaceInfo {
  return {
    id: "ws-1",
    name: "test",
    path: "/ws",
    preset: "default",
    workspaceType: "local",
    ...overrides,
  };
}

const noSubdirs: SessionSubdirectoryResolver = () => [];

// ---------------------------------------------------------------------------
// readOpencodeActivityAtDirectory
// ---------------------------------------------------------------------------

describe("readOpencodeActivityAtDirectory", () => {
  test("正常返回空表（无活跃会话）", async () => {
    const client = mockClient();
    const factory = makeFactory(client);
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(result).toEqual({});
  });

  test("识别 busy 与 retry 状态", async () => {
    const client = mockClient({
      session: {
        status: () =>
          Promise.resolve({
            data: { s1: { type: "busy" }, s2: { type: "retry" }, s3: { type: "idle" } },
            error: undefined,
            response: new Response(),
          }),
      },
    });
    const factory = makeFactory(client);
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(result).toEqual({ s1: "busy", s2: "busy" });
  });

  test("识别 waiting（permission 与 question）", async () => {
    const client = mockClient({
      session: {
        status: () =>
          Promise.resolve({ data: {}, error: undefined, response: new Response() }),
      },
      permission: {
        list: () =>
          Promise.resolve({
            data: [{ sessionID: "s1" }, { sessionID: "s2" }],
            error: undefined,
            response: new Response(),
          }),
      },
      question: {
        list: () =>
          Promise.resolve({
            data: [{ sessionID: "s2" }, { sessionID: "s3" }],
            error: undefined,
            response: new Response(),
          }),
      },
    });
    const factory = makeFactory(client);
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(result).toEqual({ s1: "waiting", s2: "waiting", s3: "waiting" });
  });

  test("waiting 优先于 busy", async () => {
    const client = mockClient({
      session: {
        status: () =>
          Promise.resolve({
            data: { s1: { type: "busy" } },
            error: undefined,
            response: new Response(),
          }),
      },
      permission: {
        list: () =>
          Promise.resolve({
            data: [{ sessionID: "s1" }],
            error: undefined,
            response: new Response(),
          }),
      },
    });
    const factory = makeFactory(client);
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(result).toEqual({ s1: "waiting" });
  });

  test("空目录时为 null 仍然调用工厂（无 directoryOverride）", async () => {
    let calledWithOverride: string | undefined;
    const factory = ((_c, _w, directoryOverride, options) => {
      calledWithOverride = directoryOverride;
      expect(options).toEqual({ markTouched: false });
      return mockClient();
    }) as OpencodeActivityClientFactory;
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, null);
    expect(result).toEqual({});
    expect(calledWithOverride).toBeUndefined();
  });

  test("异常时返回空表", async () => {
    const client = mockClient({
      session: {
        status: () => Promise.reject(new Error("connection failed")),
      },
    });
    const factory = makeFactory(client);
    const result = await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(result).toEqual({});
  });

  test("创建 client 时使用 markTouched: false", async () => {
    let capturedOptions: { markTouched?: boolean } | undefined;
    const factory = ((_c, _w, _d, options) => {
      capturedOptions = options;
      return mockClient();
    }) as OpencodeActivityClientFactory;
    await readOpencodeActivityAtDirectory(config(), workspace(), factory, "/ws");
    expect(capturedOptions).toEqual({ markTouched: false });
  });
});

// ---------------------------------------------------------------------------
// readWorkspaceActivitySummary
// ---------------------------------------------------------------------------

describe("readWorkspaceActivitySummary", () => {
  test("汇总多个目录的结果", async () => {
    // 确保子目录被 touched（否则 selectWorkspaceActivityScanDirectories 会过滤掉）
    markOpencodeDirectoryTouched("/ws/sub");

    const clientRoot = mockClient({
      session: {
        status: () =>
          Promise.resolve({
            data: { s1: { type: "busy" } },
            error: undefined,
            response: new Response(),
          }),
      },
    });
    const clientSub = mockClient({
      session: {
        status: () =>
          Promise.resolve({
            data: { s2: { type: "busy" } },
            error: undefined,
            response: new Response(),
          }),
      },
    });

    const factory: OpencodeActivityClientFactory = (
      _config, _workspace, directoryOverride, _options,
    ) => directoryOverride === "/ws/sub" ? clientSub : clientRoot;

    const result = await readWorkspaceActivitySummary(
      config(),
      workspace(),
      "/ws",
      factory,
      () => ["/ws/sub"],
    );
    expect(result).toEqual({ s1: "busy", s2: "busy" });
  });

  test("touchedOnly 空集早退：root 存在且未 touched 时返回空", async () => {
    const result = await readWorkspaceActivitySummary(
      config(),
      workspace(),
      "/ws",
      () => { throw new Error("should not be called"); },
      () => [],
      { touchedOnly: true },
    );
    expect(result).toEqual({});
  });

  test("touchedOnly 空集早退：root 为 null 时回退到查询默认实例", async () => {
    let factoryCalled = false;
    const factory = (() => {
      factoryCalled = true;
      return mockClient();
    }) as OpencodeActivityClientFactory;
    const result = await readWorkspaceActivitySummary(
      config(),
      workspace(),
      null,
      factory,
      () => [],
      { touchedOnly: true },
    );
    expect(result).toEqual({});
    expect(factoryCalled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// workspaceHasBusySessions
// ---------------------------------------------------------------------------

describe("workspaceHasBusySessions", () => {
  test("有忙碌会话时返回 true", async () => {
    markOpencodeDirectoryTouched("/ws");
    const client = mockClient({
      session: {
        status: () =>
          Promise.resolve({
            data: { s1: { type: "busy" } },
            error: undefined,
            response: new Response(),
          }),
      },
    });
    const factory = makeFactory(client);
    const result = await workspaceHasBusySessions(config(), workspace(), "/ws", factory, noSubdirs);
    expect(result).toBe(true);
  });

  test("无忙碌会话时返回 false", async () => {
    markOpencodeDirectoryTouched("/ws");
    const client = mockClient();
    const factory = makeFactory(client);
    const result = await workspaceHasBusySessions(config(), workspace(), "/ws", factory, noSubdirs);
    expect(result).toBe(false);
  });
});