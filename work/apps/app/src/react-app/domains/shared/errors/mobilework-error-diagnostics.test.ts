import { describe, expect, test } from "bun:test";

import { FEEDBACK_CONTENT_MAX_LENGTH } from "@/react-app/domains/settings/mobilework/lib/feedback-report-client";

import { buildMobileWorkErrorDiagnosticReport, buildReportPrefill, createMobileWorkErrorReporter, mobileWorkErrorAggregationKey, reportMobileWorkError } from "./mobilework-error-diagnostics";
import { resolveMobileWorkConnectorError, resolveMobileWorkError } from "./mobilework-error";

describe("MobileWork error diagnostics", () => {
  test("无 traceId 的同一展示实例只上报一次；变化和其他实例仍上报", () => {
    const original = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => { calls.push(args); };
    try {
      const report = createMobileWorkErrorReporter();
      const error = { ...resolveMobileWorkError("sessionFailed"), diagnosticMessage: "File not found" };
      for (let index = 0; index < 100; index++) report({ ...error });
      expect(calls).toHaveLength(1);
      report({ ...error, diagnosticMessage: "Connection closed" });
      expect(calls).toHaveLength(2);
      report({ ...error });
      expect(calls).toHaveLength(3);
      createMobileWorkErrorReporter()({ ...error });
      expect(calls).toHaveLength(4);
    } finally {
      console.error = original;
    }
  });

  const error = resolveMobileWorkConnectorError({
    errorId: "connectorNetworkFailed",
    traceId: "trace-1",
    causeCode: "ECONNRESET",
    boundary: "router",
    diagnosticMessage: "Bearer secret user@example.test /Users/noah/config.json",
  });

  test("诊断复制只包含稳定字段和脱敏上下文", () => {
    const report = buildMobileWorkErrorDiagnosticReport(error, new Date("2026-08-10T00:00:00.000Z"));
    expect(report).toContain('"code": "MW106050006"');
    expect(report).toContain('"traceId": "trace-1"');
    expect(report).toContain('"boundary": "router"');
    expect(report).not.toContain("user@example.test");
    expect(report).not.toContain("/Users/noah");
    expect(report).not.toContain("Bearer secret");
  });

  test("聚合维度不依赖本地化标题和描述", () => {
    expect(mobileWorkErrorAggregationKey(error)).toContain("MW106050006:router:");
    expect(mobileWorkErrorAggregationKey({ ...error, title: "changed", description: "changed" }))
      .toBe(mobileWorkErrorAggregationKey(error));
  });

  test("reportMobileWorkError 以字符串输出诊断（console-message 桥不会退化成 [object Object]）", () => {
    const original = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      calls.push(args);
    };
    try {
      reportMobileWorkError(resolveMobileWorkConnectorError({
        errorId: "connectorNetworkFailed",
        traceId: "trace-log-form",
        causeCode: "ECONNRESET",
        boundary: "renderer",
      }));
    } finally {
      console.error = original;
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe("[mobilework:error]");
    expect(typeof calls[0]?.[1]).toBe("string");
    expect(String(calls[0]?.[1])).toContain('"code": "MW106050006"');
  });
});

/**
 * 一键上报的预填正文。意见箱正文上限 150 字，完整诊断 JSON 会被硬截断成
 * `"httpStat` 这种半截，所以正文必须是短句；码与追踪编号要完整保留。
 */
describe("一键上报预填正文", () => {
  test("网络超时给出短句，带完整错误码与追踪编号", () => {
    const traceId = "2517fef7-2a00-4a56-8482-c3199775cb6d";
    const text = buildReportPrefill({
      title: "网络链接超时",
      description: "请求模型服务 180 秒内未得到响应，判定为网络连接失败。请检查网络后重新发送。",
      code: "MW103032001",
      traceId,
    });

    expect(text.length).toBeLessThanOrEqual(FEEDBACK_CONTENT_MAX_LENGTH);
    expect(text.startsWith("网络链接超时：")).toBe(true);
    expect(text).toContain("MW103032001");
    expect(text.endsWith(traceId)).toBe(true);
    // 不能再把诊断 JSON 塞进正文（否则会被输入框截成半截）。
    expect(text.startsWith("{")).toBe(false);
  });

  test("说明过长时只截说明，错误码与追踪编号原样保留", () => {
    const traceId = "trace-0123456789abcdef";
    const text = buildReportPrefill({
      title: "模型服务长时间未响应",
      description: "超过 5 分钟无数据，".repeat(20),
      code: "MW104032002",
      traceId,
    });

    expect(text.length).toBeLessThanOrEqual(FEEDBACK_CONTENT_MAX_LENGTH);
    expect(text.endsWith(traceId)).toBe(true);
    expect(text).toContain("MW104032002");
    expect(text).toContain("…");
  });

  test("没有码与追踪编号时只给标题与说明", () => {
    const text = buildReportPrefill({
      title: "已中止",
      description: "任务已停止。",
      code: null,
      traceId: null,
    });

    expect(text).toBe("已中止：任务已停止。");
    expect(text.includes("\n")).toBe(false);
  });
});
