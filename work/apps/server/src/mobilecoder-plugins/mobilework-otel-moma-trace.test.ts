import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// 直接打在被 pnpm patch 过的真实 npm 包上（patches/@devtheops__opencode-plugin-otel@1.5.1.patch，
// patch 给 dist/index.js 增加了 __mwCreateMomaTraceResolver 导出）：这里测的是
// 引擎进程内实际运行的匹配逻辑——优先按 llm span 的 traceId/spanId 精确匹配
// registry entry（标题生成等内部调用插队不错位），无 spanContext 时退回
// MW_MODEL_TRACE_REGISTRY registry 的按序消费。
import { __mwCreateMomaTraceResolver } from "@devtheops/opencode-plugin-otel";

// 测试夹具：registry entry 的 traceId/spanId 来自 model-proxy 解析的入站
// traceparent（32/16 位小写 hex）；读侧只比较字符串，不重新拼装。
const TRACE_TITLE = "0af7651916cd43dd8448eb211c80319c";
const SPAN_TITLE = "b7ad6b7169203331";
const TRACE_MAIN = "92395f37c58fd171c564d5dfb7778f14";
const SPAN_MAIN = "21cc3b2d7ea431b3";

function withRegistryFile(lines: string[], fn: (file: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "mobilework-otel-moma-trace-"));
  const file = path.join(dir, "model-trace-registry.ndjson");
  try {
    writeFileSync(file, lines.map((line) => `${line}\n`).join(""), "utf8");
    fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function entry(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    v: 1,
    sessionId: "ses-1",
    msgId: "msg-1",
    modelCallId: "mcall_a",
    xTraceId: "trace-1",
    apiTraceId: "api-trace-1",
    providerId: "moma",
    model: "moma/auto",
    reason: "completed",
    at: Date.now() + 60_000, // 晚于 resolver 创建时刻：视为「本进程运行期写入」
    ...overrides,
  });
}

describe("__mwCreateMomaTraceResolver（moma trace id registry 消费方）", () => {
  test("MW_MODEL_TRACE_REGISTRY 未设置时返回 null（调用方跳过，零开销）", () => {
    expect(__mwCreateMomaTraceResolver({})).toBeNull();
    expect(__mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: "   " })).toBeNull();
  });

  test("按 sessionID:parentID 键的追加顺序每次取下一个 entry", () => {
    withRegistryFile(
      [
        entry({ modelCallId: "mcall_1", xTraceId: "t-1" }),
        entry({ modelCallId: "mcall_2", xTraceId: null, apiTraceId: null }),
        entry({ msgId: "msg-2", modelCallId: "mcall_3", xTraceId: "t-3" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        expect(resolver).not.toBeNull();
        if (!resolver) return;
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({
          "llm.moma.x_trace_id": "t-1",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_1",
          "input.x_msg_id": "msg-1",
        });
        // 值为 null 的字段不加 key，但 entry 仍被消费（保证条数对齐）。
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({
          "input.x_model_call_id": "mcall_2",
          "input.x_msg_id": "msg-1",
        });
        // 同键 exhausted 后返回空对象，不循环、不报错。
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({});
        // 不同键互不影响。
        expect(resolver.resolve("ses-1", "msg-2")).toEqual({
          "llm.moma.x_trace_id": "t-3",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_3",
          "input.x_msg_id": "msg-2",
        });
        // 未记录的键（非 moma 模型 / registry 缺失都是这个路径）。
        expect(resolver.resolve("ses-other", "msg-x")).toEqual({});
      },
    );
  });

  test("messageID 记忆化：同键第二次调用返回同一 entry 且不重复消费（span 属性与日志共享）", () => {
    withRegistryFile(
      [
        entry({ modelCallId: "mcall_1", xTraceId: "t-1" }),
        entry({ modelCallId: "mcall_2", xTraceId: "t-2" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        // 同一 assistant 消息：span 完成属性与 api_request/api_error 日志各调一次
        // resolve，必须拿到同一条 registry entry（第二次返回缓存，游标不前进）。
        const first = resolver.resolve("ses-1", "msg-1", "asst-1");
        expect(first).toEqual({
          "llm.moma.x_trace_id": "t-1",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_1",
          "input.x_msg_id": "msg-1",
        });
        expect(resolver.resolve("ses-1", "msg-1", "asst-1")).toEqual(first);
        // 下一个 assistant 消息（同 parentID，引擎重试场景）：消费的是下一条 entry，
        // 证明记忆化没有吞掉后续调用的按序消费。
        expect(resolver.resolve("ses-1", "msg-1", "asst-2")).toEqual({
          "llm.moma.x_trace_id": "t-2",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_2",
          "input.x_msg_id": "msg-1",
        });
        // 记忆化按消息粒度：asst-2 的结果也被记忆，重复调用不越界消费。
        expect(resolver.resolve("ses-1", "msg-1", "asst-2")).toEqual({
          "llm.moma.x_trace_id": "t-2",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_2",
          "input.x_msg_id": "msg-1",
        });
        expect(resolver.resolve("ses-1", "msg-1", "asst-3")).toEqual({});
      },
    );
  });

  test("memo 有 FIFO 上限：超过 500 条消息后最早消息的缓存被淘汰，不会无界增长", () => {
    const lines = Array.from({ length: 501 }, (_, i) =>
      entry({ modelCallId: `mcall_${i}`, xTraceId: `t-${i}` }),
    );
    withRegistryFile(lines, (file) => {
      const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
      if (!resolver) throw new Error("resolver should exist");
      for (let i = 0; i < 501; i += 1) {
        expect(resolver.resolve("ses-1", "msg-1", `asst-${i}`)["llm.moma.x_trace_id"]).toBe(`t-${i}`);
      }
      // 第 501 次写入触发 FIFO 淘汰 asst-0 的 memo：再次解析不再命中缓存，
      // 而是按游标继续消费（entry 已取完）——证明缓存不会随消息数无限增长。
      expect(resolver.resolve("ses-1", "msg-1", "asst-0")).toEqual({});
      // 最新一条仍在缓存中，重复调用仍命中。
      expect(resolver.resolve("ses-1", "msg-1", "asst-500")["llm.moma.x_trace_id"]).toBe("t-500");
    });
  });

  test("messageID 缺省时保持按序消费（不记忆化，兼容既有调用方）", () => {
    withRegistryFile(
      [entry({ modelCallId: "mcall_1", xTraceId: "t-1" })],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(resolver.resolve("ses-1", "msg-1")["llm.moma.x_trace_id"]).toBe("t-1");
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({});
      },
    );
  });

  test("过滤基准是模块加载时刻：先落盘的 entry 首条完成消息也能拿到（首条不丢字段）", () => {
    // 实机回归（2026-09-24）：旧实现把过滤基准取为 resolver 首次创建时刻（由第一条
    // 完成消息驱动），该消息自己的 entry（proxy finish() 在其完成前几百毫秒写入）
    // at 略早于基准，被误判为「上一进程残留」跳过且游标已前进——每个引擎进程第一条
    // 完成的 llm span/api_request 必丢 moma 字段。修复后基准 = 插件模块加载时刻，
    // 本用例先落盘、后建 resolver，at=Date.now()（晚于模块加载、早于 resolver 创建）
    // 的 entry 必须能取到；真正早于模块加载的残留仍被跳过。
    withRegistryFile(
      [
        entry({ modelCallId: "mcall_stale", xTraceId: "t-stale", at: Date.now() - 3_600_000 }),
        entry({ modelCallId: "mcall_first", xTraceId: "t-first", at: Date.now() }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({
          "llm.moma.x_trace_id": "t-first",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_first",
          "input.x_msg_id": "msg-1",
        });
      },
    );
  });

  test("at 早于插件进程启动时间的 entry 被跳过（防引擎重启后游标错位吃到旧值）", () => {
    withRegistryFile(
      [
        entry({ modelCallId: "mcall_stale", xTraceId: "t-stale", at: Date.now() - 60_000 }),
        entry({ modelCallId: "mcall_fresh", xTraceId: "t-fresh" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(resolver.resolve("ses-1", "msg-1")).toEqual({
          "llm.moma.x_trace_id": "t-fresh",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_fresh",
          "input.x_msg_id": "msg-1",
        });
      },
    );
  });

  test("entry 未写入时 resolve 返回 {} 且不缓存：落盘后同键同消息能拿到 entry", () => {
    // 实机竞态（2026-09-24）：消息完成事件到达时 model-proxy 可能尚未写 registry，
    // resolve 拿到空——这个空结果绝不能进 memo，否则后续重查被缓存挡住。空结果
    // 不入记忆化，同键第二次调用在 entry 落盘后必须能取到（游标按真实消费推进）。
    withRegistryFile([], (file) => {
      const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
      if (!resolver) throw new Error("resolver should exist");
      expect(resolver.resolve("ses-1", "msg-1", "asst-1")).toEqual({});
      appendFileSync(file, `${entry({ modelCallId: "mcall_1", xTraceId: "t-1" })}\n`, "utf8");
      expect(resolver.resolve("ses-1", "msg-1", "asst-1")).toEqual({
        "llm.moma.x_trace_id": "t-1",
        "llm.moma.api_trace_id": "api-trace-1",
        "input.x_model_call_id": "mcall_1",
        "input.x_msg_id": "msg-1",
      });
    });
  });

  test("损坏行/缺 sessionId 行被跳过，不影响后续解析", () => {
    withRegistryFile(
      ["not-json", "{}", entry({ sessionId: "", xTraceId: "t-bad" }), entry({ xTraceId: "t-good" })],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(resolver.resolve("ses-1", "msg-1")["llm.moma.x_trace_id"]).toBe("t-good");
      },
    );
  });

  test("registry 追加新行后下一次 resolve 可见（mtime/size 缓存失效）", () => {
    withRegistryFile([entry({ modelCallId: "mcall_1", xTraceId: "t-1" })], (file) => {
      const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
      if (!resolver) throw new Error("resolver should exist");
      expect(resolver.resolve("ses-1", "msg-1")["llm.moma.x_trace_id"]).toBe("t-1");

      // 模拟 model-proxy 追加（等一个毫秒级间隔让 mtime/size 变化可观测）。
      appendFileSync(file, `${entry({ modelCallId: "mcall_2", xTraceId: "t-2" })}\n`, "utf8");
      const stat = statSync(file);
      expect(stat.size).toBeGreaterThan(0);
      expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
      expect(resolver.resolve("ses-1", "msg-1")).toEqual({
        "llm.moma.x_trace_id": "t-2",
        "llm.moma.api_trace_id": "api-trace-1",
        "input.x_model_call_id": "mcall_2",
        "input.x_msg_id": "msg-1",
      });
    });
  });

  test("registry 文件缺失/目录被清时 fail-open 返回空对象", () => {
    const resolver = __mwCreateMomaTraceResolver({
      MW_MODEL_TRACE_REGISTRY: path.join(tmpdir(), "mobilework-otel-moma-missing", "reg.ndjson"),
    });
    if (!resolver) throw new Error("resolver should exist");
    expect(resolver.resolve("ses-1", "msg-1")).toEqual({});
  });

  test("响应体回显的 model/provider 进 llm.moma.model / llm.moma.provider_id（缺失/空串不加 key）", () => {
    withRegistryFile(
      [
        entry({ responseModel: "claude-4.5", responseProvider: "moma" }),
        entry({ responseModel: "", responseProvider: null }),
        entry({}),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        // 双字段非空：正常上报。
        const first = resolver.resolve("ses-1", "msg-1");
        expect(first["llm.moma.model"]).toBe("claude-4.5");
        expect(first["llm.moma.provider_id"]).toBe("moma");
        // 空串 / null：不加 key，entry 仍被消费。
        const second = resolver.resolve("ses-1", "msg-1");
        expect(second).not.toHaveProperty("llm.moma.model");
        expect(second).not.toHaveProperty("llm.moma.provider_id");
        // 字段缺失：同样不加 key。
        const third = resolver.resolve("ses-1", "msg-1");
        expect(third).not.toHaveProperty("llm.moma.model");
        expect(third).not.toHaveProperty("llm.moma.provider_id");
      },
    );
  });

  test("spanContext 精确匹配：标题生成等内部调用插队的 entry 不被误消费（同 key）", () => {
    // 实机缺陷（hotfix/otel-traceparent-consistency 项1）：标题生成内部调用不带
    // 自己的 x-msg-id 时，registry 的 msgId 会兜底成当前轮用户消息 id，与主调用
    // 同键并插队在它前面；旧实现按序消费会把标题调用的 modelCallId 挂到主消息上。
    // 修复后按 msgSpan 的 traceId/spanId 精确匹配。
    withRegistryFile(
      [
        entry({ traceId: TRACE_TITLE, spanId: SPAN_TITLE, modelCallId: "mcall_title", xTraceId: "t-title" }),
        entry({ traceId: TRACE_MAIN, spanId: SPAN_MAIN, modelCallId: "mcall_main", xTraceId: "t-main" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        const matched = resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN });
        expect(matched).toEqual({
          "llm.moma.x_trace_id": "t-main",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_main",
          "input.x_msg_id": "msg-1",
        });
        // 记忆化：span 完成属性与 api_request/api_error 日志共享同一结果。
        expect(resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN })).toEqual(matched);
        // 标题 entry 未被消费：按序游标仍从第一条开始（trace 未开启的降级路径行为不变）。
        expect(resolver.resolve("ses-1", "msg-1")["input.x_model_call_id"]).toBe("mcall_title");
        expect(resolver.resolve("ses-1", "msg-1")["input.x_model_call_id"]).toBe("mcall_main");
      },
    );
  });

  test("spanContext 匹配不到返回 {} 且不推进按序游标（不消费其他条目）", () => {
    withRegistryFile(
      [entry({ traceId: TRACE_TITLE, spanId: SPAN_TITLE, modelCallId: "mcall_title" })],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        // 主调用的 entry 尚未落盘：返回空结果，但不占用/跳过任何 entry。
        expect(resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN })).toEqual({});
        // 空结果不缓存：entry 落盘后同键同消息能拿到。
        appendFileSync(
          file,
          `${entry({ traceId: TRACE_MAIN, spanId: SPAN_MAIN, modelCallId: "mcall_main" })}\n`,
          "utf8",
        );
        expect(
          resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN })["input.x_model_call_id"],
        ).toBe("mcall_main");
        // 按序游标未被 span 路径推进：标题 entry 仍在原位。
        expect(resolver.resolve("ses-1", "msg-1")["input.x_model_call_id"]).toBe("mcall_title");
      },
    );
  });

  test("同 span 多条（重试）取最近一条", () => {
    withRegistryFile(
      [
        entry({ traceId: TRACE_MAIN, spanId: SPAN_MAIN, modelCallId: "mcall_retry_1", xTraceId: "t-1" }),
        entry({ traceId: TRACE_MAIN, spanId: SPAN_MAIN, modelCallId: "mcall_retry_2", xTraceId: "t-2" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(
          resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN }),
        ).toEqual({
          "llm.moma.x_trace_id": "t-2",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_retry_2",
          "input.x_msg_id": "msg-1",
        });
      },
    );
  });

  test("spanContext 缺失/形状不完整时退回按序消费（trace 未开启的降级路径）", () => {
    withRegistryFile(
      [
        entry({ modelCallId: "mcall_legacy", xTraceId: "t-legacy" }),
        entry({ modelCallId: "mcall_legacy_2", xTraceId: "t-legacy-2" }),
      ],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        // undefined（trace 关闭）：按序取第一条。
        expect(resolver.resolve("ses-1", "msg-1", "asst-1", undefined)).toEqual({
          "llm.moma.x_trace_id": "t-legacy",
          "llm.moma.api_trace_id": "api-trace-1",
          "input.x_model_call_id": "mcall_legacy",
          "input.x_msg_id": "msg-1",
        });
        // null：同样退回按序消费。
        expect(resolver.resolve("ses-1", "msg-1", "asst-2", null)["input.x_model_call_id"]).toBe("mcall_legacy_2");
        // 形状不完整（空 traceId/spanId）不进入 span 匹配（其 key 永不命中），
        // 按序游标已耗尽返回 {}。
        expect(resolver.resolve("ses-1", "msg-1", "asst-3", { traceId: "", spanId: "" })).toEqual({});
      },
    );
  });

  test("无 traceId/spanId 的旧外形 entry 不参与 span 匹配（不误命中）", () => {
    withRegistryFile(
      [entry({ modelCallId: "mcall_legacy", xTraceId: "t-legacy" })],
      (file) => {
        const resolver = __mwCreateMomaTraceResolver({ MW_MODEL_TRACE_REGISTRY: file });
        if (!resolver) throw new Error("resolver should exist");
        expect(resolver.resolve("ses-1", "msg-1", "asst-1", { traceId: TRACE_MAIN, spanId: SPAN_MAIN })).toEqual({});
        // 旧外形 entry 仍可被按序降级路径消费（引擎未注入 traceparent 的场景）。
        expect(resolver.resolve("ses-1", "msg-1")["input.x_model_call_id"]).toBe("mcall_legacy");
      },
    );
  });
});
