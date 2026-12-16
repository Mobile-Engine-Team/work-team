// 单轮口径：速率、耗时与终态。终态判决走共享模块，这里只测适配层；传哪一组消息
// （本轮 vs 整会话）由调用方决定，界面传的都是本轮那一组。

import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import type { ReportTokenBuckets } from "@openwork/types/reporting";

import type { OpencodeUIMessageFacts } from "../sync/opencode-message-metadata";
import { opencodeGenerationTime } from "../sync/opencode-part-metadata";
import {
  formatTokensPerSecond,
  readRunElapsedMs,
  readRunGeneration,
  resolveRunQaStatus,
} from "./token-usage";

function message(id: string, facts?: OpencodeUIMessageFacts): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [],
    ...(facts ? { metadata: { opencode: facts } } : {}),
  };
}

function messageWithParts(
  id: string,
  facts: OpencodeUIMessageFacts | undefined,
  parts: UIMessage["parts"],
): UIMessage {
  return {
    id,
    role: "assistant",
    parts,
    ...(facts ? { metadata: { opencode: facts } } : {}),
  };
}

/** 正文段的生成时刻（写入形状与 part-mapper / usechat-adapter 一致）。 */
function generatedText(start: number, end: number): UIMessage["parts"][number] {
  return {
    type: "text",
    text: "t",
    state: "done",
    providerMetadata: { opencode: { partId: "p", ...opencodeGenerationTime({ start, end }) } },
  };
}

/** 工具调用段的生成结束时刻 = 参数生成完、开始执行的时刻。 */
function generatedToolCall(generationEndedAt: number): UIMessage["parts"][number] {
  return {
    type: "dynamic-tool",
    toolName: "write",
    toolCallId: "call",
    state: "input-streaming",
    input: {},
    callProviderMetadata: {
      opencode: { partId: "call", ...opencodeGenerationTime({ end: generationEndedAt }) },
    },
  };
}

function buckets(partial: Partial<ReportTokenBuckets> = {}): ReportTokenBuckets {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, ...partial };
}

describe("formatTokensPerSecond", () => {
  test("输出量 ÷ 耗时，两位小数 + t/s", () => {
    // 2312 token / 100 秒 = 23.12 t/s
    expect(formatTokensPerSecond(2_312, 100_000)).toBe("23.12t/s");
    // 1 token / 20 秒 = 0.05 t/s
    expect(formatTokensPerSecond(1, 20_000)).toBe("0.05t/s");
    expect(formatTokensPerSecond(500, 1_000)).toBe("500.00t/s");
  });

  test("无输出或分母无意义时不产出速率", () => {
    expect(formatTokensPerSecond(0, 1_000)).toBeNull();
    expect(formatTokensPerSecond(100, 0)).toBeNull();
    expect(formatTokensPerSecond(100, -1)).toBeNull();
    expect(formatTokensPerSecond(Number.NaN, 1_000)).toBeNull();
  });
});

describe("readRunElapsedMs", () => {
  test("单步任务也有真实耗时（首末同一条消息）：发起 → 完成", () => {
    const single = message("m1", { created: 1_000, completed: 80_000, finish: "stop" });
    expect(readRunElapsedMs([single], { running: false, now: 999_999 })).toBe(79_000);
  });

  test("多步任务取首条 created → 末条 completed", () => {
    const items = [
      message("m1", { created: 1_000, completed: 5_000 }),
      message("m2", { created: 5_100, completed: 80_000 }),
    ];
    expect(readRunElapsedMs(items, { running: false, now: 999_999 })).toBe(79_000);
  });

  test("运行中以 now 作结束点，落定前后连续", () => {
    const items = [message("m1", { created: 1_000 })];
    expect(readRunElapsedMs(items, { running: true, now: 31_000 })).toBe(30_000);
  });

  test("没有 completed 时回落到 created；时间戳不足返回 null", () => {
    const items = [message("m1", { created: 1_000 }), message("m2", { created: 4_000 })];
    expect(readRunElapsedMs(items, { running: false, now: 0 })).toBe(3_000);
    expect(readRunElapsedMs([message("m1")], { running: false, now: 5_000 })).toBeNull();
    expect(readRunElapsedMs([], { running: false, now: 5_000 })).toBeNull();
  });
});

describe("readRunGeneration", () => {
  test("分母是生成时段：首 token 等待与完成收尾都不计", () => {
    const msg = messageWithParts(
      "m1",
      { created: 1_000, completed: 30_000, tokens: buckets({ output: 600 }) },
      [generatedText(5_000, 25_000)],
    );
    expect(readRunGeneration([msg])).toEqual({ outputTokens: 600, generationMs: 20_000 });
    // 同一笔 token：整轮跨度 29s → 20.69t/s；生成时段 20s → 30.00t/s。
    expect(formatTokensPerSecond(600, 29_000)).toBe("20.69t/s");
    expect(formatTokensPerSecond(600, 20_000)).toBe("30.00t/s");
  });

  test("工具轮末端取「参数生成完、开始执行」的时刻，工具执行时段不进分母", () => {
    const msg = messageWithParts(
      "m1",
      // completed 远在工具执行之后（真实数据里有 29 分钟量级的样本）。
      { created: 1_000, completed: 1_812_000, tokens: buckets({ output: 300 }) },
      [generatedText(6_000, 20_000), generatedToolCall(21_000)],
    );
    expect(readRunGeneration([msg])).toEqual({ outputTokens: 300, generationMs: 15_000 });
  });

  test("在飞的 step 两端都不计（速率在 step 内不动，step 结束跳一次）", () => {
    const settled = messageWithParts(
      "m1",
      { created: 1_000, completed: 9_000, tokens: buckets({ output: 100 }) },
      [generatedText(2_000, 7_000)],
    );
    const inFlight = messageWithParts("m2", { created: 10_000 }, [generatedText(11_000, 15_000)]);
    expect(readRunGeneration([settled, inFlight])).toEqual({ outputTokens: 100, generationMs: 5_000 });
  });

  test("缺 part 时刻的消息按 created → completed 兜底，不吃掉整轮", () => {
    const noPartTime = messageWithParts(
      "m1",
      { created: 1_000, completed: 9_000, tokens: buckets({ output: 100 }) },
      [],
    );
    const withPartTime = messageWithParts(
      "m2",
      { created: 10_000, completed: 40_000, tokens: buckets({ output: 200 }) },
      [generatedText(12_000, 30_000)],
    );
    expect(readRunGeneration([noPartTime, withPartTime])).toEqual({
      outputTokens: 300,
      generationMs: 8_000 + 18_000,
    });
  });

  test("没有用量的消息不进分母（分子分母始终成对）", () => {
    const noTokens = messageWithParts("m1", { created: 1_000, completed: 9_000 }, [generatedText(2_000, 8_000)]);
    const withTokens = messageWithParts(
      "m2",
      { created: 10_000, completed: 40_000, tokens: buckets({ output: 200 }) },
      [generatedText(12_000, 30_000)],
    );
    expect(readRunGeneration([noTokens, withTokens])).toEqual({ outputTokens: 200, generationMs: 18_000 });
  });

  test("多步一轮：时段与输出 token 各自求和（本机引擎实测的一轮三步）", () => {
    const base = 1_791_506_392_360;
    const steps = [
      { created: base, completed: base + 51_515, output: 2_649, start: base + 5_745, end: base + 5_745 + 45_615 },
      { created: base + 51_522, completed: base + 56_537, output: 110, start: base + 51_522 + 3_115, end: base + 51_522 + 3_115 + 1_889 },
      { created: base + 56_542, completed: base + 66_716, output: 164, start: base + 56_542 + 5_162, end: base + 56_542 + 5_162 + 4_998 },
    ].map((step, index) => messageWithParts(
      `m${index}`,
      { created: step.created, completed: step.completed, tokens: buckets({ output: step.output }) },
      [generatedText(step.start, step.end)],
    ));

    const generation = readRunGeneration(steps);
    expect(generation.outputTokens).toBe(2_923);
    expect(generation.generationMs).toBe(52_502);
    expect(formatTokensPerSecond(generation.outputTokens, generation.generationMs ?? 0)).toBe("55.67t/s");
    // 同一轮按整轮跨度（created → completed，66.7s）算只有 43.81t/s。
    expect(formatTokensPerSecond(2_923, 66_716)).toBe("43.81t/s");
  });

  test("没有可测时段时不产出速率（不拿 0 冒充）", () => {
    expect(readRunGeneration([])).toEqual({ outputTokens: 0, generationMs: null });
    expect(readRunGeneration([messageWithParts("m1", { tokens: buckets({ output: 10 }) }, [generatedText(0, 0)])]))
      .toEqual({ outputTokens: 0, generationMs: null });
  });
});

describe("resolveRunQaStatus", () => {
  const stopOptions = { userStopped: false };

  test("没有任何引擎事实 → null（不拿没数据冒充超时）", () => {
    expect(resolveRunQaStatus([message("m1"), message("m2")], stopOptions)).toBeNull();
    expect(resolveRunQaStatus([], stopOptions)).toBeNull();
  });

  test("正常收尾 = success；有 errorName = fail", () => {
    const ok = message("m1", { created: 1, finish: "stop", tokens: buckets({ input: 10 }) });
    expect(resolveRunQaStatus([ok], stopOptions)).toBe("success");
    const failed = message("m2", { created: 2, finish: "stop", errorName: "APIError", tokens: buckets({ input: 10 }) });
    expect(resolveRunQaStatus([failed], stopOptions)).toBe("fail");
  });

  test("中止按用户意图分档：用户停止 = stop，引擎内部中止 = timeout", () => {
    const aborted = message("m1", { created: 1, errorName: "MessageAbortedError", tokens: buckets({ input: 10 }) });
    expect(resolveRunQaStatus([aborted], { userStopped: true })).toBe("stop");
    expect(resolveRunQaStatus([aborted], { userStopped: false })).toBe("timeout");
  });

  test("静默失败（无 finish 无 token）= timeout", () => {
    const silent = message("m1", { created: 1 });
    expect(resolveRunQaStatus([silent], stopOptions)).toBe("timeout");
  });

  test("一轮多 step 取时间序最后一个非 success（与上报插件同归约）", () => {
    const items = [
      message("m1", { created: 10, completed: 20, finish: "stop", tokens: buckets({ input: 1 }) }),
      message("m2", { created: 30, completed: 40, errorName: "MessageAbortedError", tokens: buckets({ input: 2 }) }),
      // 中止后恢复：末条又是 success，终态仍取那条中止（非 success 的最后一条）。
      message("m3", { created: 50, completed: 60, finish: "stop", tokens: buckets({ input: 3 }) }),
    ];
    expect(resolveRunQaStatus(items, { userStopped: false })).toBe("timeout");
    expect(resolveRunQaStatus(items, { userStopped: true })).toBe("stop");
  });
});
