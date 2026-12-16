// model-proxy 死流（180s 零字节 idle-timeout / 200 空响应 empty-stream）的渲染层
// 归因：结局分类纯函数、IPC 查询 fail-open、展示对象按 reason 选的注册表身份与诊断字段。

import { afterEach, describe, expect, test } from "bun:test";

import { installLocalStorageMock, type LocalStorageMockHandle } from "../../../../test/helpers/mock-window";
import {
  classifyProxyStreamOutcomes,
  queryRecentProxyDeadStream,
  resolveProxyDeadStreamPresentation,
  type ModelProxyDeadStreamOutcome,
} from "./proxy-stream-outcome";

const IDLE_OUTCOME: ModelProxyDeadStreamOutcome = {
  providerId: "juzhi",
  host: "gateway.internal",
  reason: "idle-timeout",
  bytes: 128,
  durationMs: 180_000,
  finishedAt: 1_000_000,
};

// 事故形态（2026-08-26）：网关 200 + 整条流零字节，4.7s 内返回。
const EMPTY_OUTCOME: ModelProxyDeadStreamOutcome = {
  providerId: "mw-auto",
  host: "gateway.internal",
  reason: "empty-stream",
  bytes: 0,
  durationMs: 0,
  finishedAt: 1_000_000,
};

describe("classifyProxyStreamOutcomes —— 近期流结局分类", () => {
  test("命中 since 窗口内最新的 idle-timeout", () => {
    const outcomes = [
      { ...IDLE_OUTCOME, finishedAt: 900_000 }, // since 之前，排除
      { ...IDLE_OUTCOME, reason: "completed", finishedAt: 1_100_000 }, // 非死流，排除
      IDLE_OUTCOME,
      { ...IDLE_OUTCOME, finishedAt: 1_050_000 },
    ];
    // 最新一条死流（finishedAt=1_050_000）胜出，而非数组顺序的第一条
    expect(classifyProxyStreamOutcomes(outcomes, { since: 950_000 })?.finishedAt).toBe(1_050_000);
  });

  test("empty-stream 与 idle-timeout 同为死流，按 finishedAt 取最新", () => {
    const outcomes = [IDLE_OUTCOME, { ...EMPTY_OUTCOME, finishedAt: 1_050_000 }];
    expect(classifyProxyStreamOutcomes(outcomes, { since: 950_000 })?.reason).toBe("empty-stream");
    // 单独出现时也必须被认出——修复前这一条会被整个跳过，用户拿不到任何归因。
    expect(classifyProxyStreamOutcomes([EMPTY_OUTCOME], { since: 950_000 })).toEqual(EMPTY_OUTCOME);
  });

  test("窗口内没有死流 → null", () => {
    expect(classifyProxyStreamOutcomes([{ ...IDLE_OUTCOME, finishedAt: 900_000 }], { since: 950_000 })).toBeNull();
    expect(classifyProxyStreamOutcomes([{ ...IDLE_OUTCOME, reason: "upstream-error" }], { since: 0 })).toBeNull();
    // completed 即便零字节也不该出现（代理已改判 empty-stream）；真出现了也不归因。
    expect(classifyProxyStreamOutcomes([{ ...EMPTY_OUTCOME, reason: "completed" }], { since: 0 })).toBeNull();
  });

  test("畸形输入不炸：非数组 / 缺字段记录一律 null", () => {
    expect(classifyProxyStreamOutcomes(undefined, { since: 0 })).toBeNull();
    expect(classifyProxyStreamOutcomes("junk", { since: 0 })).toBeNull();
    expect(classifyProxyStreamOutcomes([null, 42, { reason: 1 }], { since: 0 })).toBeNull();
  });
});

describe("queryRecentProxyDeadStream —— IPC 查询", () => {
  let handle: LocalStorageMockHandle | null = null;
  afterEach(() => {
    handle?.restore();
    handle = null;
  });

  test("无桌面桥（web 运行时）→ fail-open null", async () => {
    handle = installLocalStorageMock();
    await expect(queryRecentProxyDeadStream({ since: 0 })).resolves.toBeNull();
  });

  test("桥抛错（旧版主进程无此命令）→ fail-open null", async () => {
    handle = installLocalStorageMock({
      __MOBILEWORK_ELECTRON__: {
        invokeDesktop: () => Promise.reject(new Error("unknown command")),
      },
    });
    await expect(queryRecentProxyDeadStream({ since: 0 })).resolves.toBeNull();
  });

  test("桥返回结局数组 → 命中窗口内最新死流", async () => {
    handle = installLocalStorageMock({
      __MOBILEWORK_ELECTRON__: {
        invokeDesktop: (command: string) => Promise.resolve(
          command === "modelProxyStreamOutcomes" ? { outcomes: [IDLE_OUTCOME] } : null,
        ),
      },
    });
    await expect(queryRecentProxyDeadStream({ since: 950_000 })).resolves.toEqual(IDLE_OUTCOME);
    await expect(queryRecentProxyDeadStream({ since: 1_100_000 })).resolves.toBeNull();
  });
});

describe("resolveProxyDeadStreamPresentation —— 展示身份", () => {
  test("idle-timeout → MW104032002 + 掐流诊断字段", () => {
    const presentation = resolveProxyDeadStreamPresentation(IDLE_OUTCOME, 10);
    expect(presentation.id).toBe("modelStreamIdleTimeout");
    expect(presentation.code).toBe("MW104032002");
    expect(presentation.title).toBe("模型服务长时间未响应");
    expect(presentation.description).toContain("3 分钟");
    expect(presentation.description).toContain("10 次");
    expect(presentation.causeCode).toBe("modelProxyDeadStream");
    expect(presentation.diagnosticMessage).toContain("provider=juzhi");
    expect(presentation.diagnosticMessage).toContain("host=gateway.internal");
    expect(presentation.diagnosticMessage).toContain("reason=idle-timeout");
    expect(presentation.retryable).toBe("conditional");
    expect(presentation.action).toBe("RETRY_LATER");
  });

  test("empty-stream → MW104032003，文案不谈「N 分钟未响应」", () => {
    const presentation = resolveProxyDeadStreamPresentation(EMPTY_OUTCOME, 3);
    expect(presentation.id).toBe("modelStreamEmpty");
    expect(presentation.code).toBe("MW104032003");
    expect(presentation.title).toBe("模型服务返回空响应");
    expect(presentation.description).toContain("3 次");
    // 空响应通常几秒内返回，套用掐流的分钟数会把用户引向错误的排查方向。
    expect(presentation.description).not.toContain("分钟");
    expect(presentation.causeCode).toBe("modelProxyDeadStream");
    expect(presentation.diagnosticMessage).toContain("provider=mw-auto");
    expect(presentation.diagnosticMessage).toContain("reason=empty-stream");
    expect(presentation.diagnosticMessage).toContain("bytes=0");
    expect(presentation.retryable).toBe("conditional");
    expect(presentation.action).toBe("RETRY_LATER");
  });
});
