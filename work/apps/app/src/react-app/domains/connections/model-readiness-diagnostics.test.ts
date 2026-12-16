import { describe, expect, it } from "bun:test";

import {
  MODEL_READINESS_DIAGNOSTIC_PREFIX,
  formatModelReadinessDiagnostic,
  logModelReadinessDiagnostic,
} from "./model-readiness-diagnostics";

const base = {
  event: "prepare-not-ready" as const,
  workspaceId: "ws_abc123",
};

describe("formatModelReadinessDiagnostic", () => {
  it("固定前缀 + 稳定字段顺序，便于现场 grep 与 diff", () => {
    const line = formatModelReadinessDiagnostic({
      ...base,
      workspaceKind: "local",
      purpose: "runtime",
      status: "unreachable",
      failureReason: "runtime-incomplete",
      attempt: 5,
      maxRetries: 5,
      explicitEndpoint: true,
      error: "Configured model providers are not ready: p1/model-x",
    });
    expect(line.startsWith(`${MODEL_READINESS_DIAGNOSTIC_PREFIX} `)).toBe(true);
    expect(line).toBe(
      "[model-readiness] event=prepare-not-ready workspace=ws_abc123 kind=local " +
        "purpose=runtime status=unreachable reason=runtime-incomplete " +
        "explicitEndpoint=yes attempt=5/5 " +
        "error=Configured model providers are not ready: p1/model-x",
    );
  });

  it("多行 / 带堆栈的 error 压成一行（否则 grep 会断在第一条换行）", () => {
    const line = formatModelReadinessDiagnostic({
      ...base,
      error: "provider.list timed out after 30000ms\n  at fetchProviderList\n  at loader",
    });
    expect(line).not.toContain("\n");
    expect(line).toContain("error=provider.list timed out after 30000ms at fetchProviderList at loader");
  });

  it("缺字段不乱序、不留空占位", () => {
    const line = formatModelReadinessDiagnostic(base);
    expect(line).toBe("[model-readiness] event=prepare-not-ready workspace=ws_abc123");
  });

  it("没有 maxRetries 时只报 attempt，不产出 `attempt=0/?` 半截值", () => {
    expect(formatModelReadinessDiagnostic({ ...base, attempt: 0 })).toContain("attempt=0");
    expect(formatModelReadinessDiagnostic({ ...base, attempt: 0 })).not.toContain("attempt=0/");
    expect(formatModelReadinessDiagnostic({ ...base, attempt: 2, maxRetries: 5 })).toContain(
      "attempt=2/5",
    );
  });

  it("workspaceId 为空时给 (none)，不产出 `workspace=` 这种空值", () => {
    expect(formatModelReadinessDiagnostic({ ...base, workspaceId: "" })).toContain(
      "workspace=(none)",
    );
  });

  it("显式端点用 yes/no：区分「端点没解析出来」与「端点有效但引擎读不通」", () => {
    expect(
      formatModelReadinessDiagnostic({ ...base, event: "endpoint-unresolved", explicitEndpoint: false }),
    ).toContain("explicitEndpoint=no");
    expect(
      formatModelReadinessDiagnostic({ ...base, event: "endpoint-unresolved", explicitEndpoint: true }),
    ).toContain("explicitEndpoint=yes");
  });

  it("首发的重试次数进日志（回答「静默重试有没有挡住」）", () => {
    const line = formatModelReadinessDiagnostic({
      ...base,
      event: "first-send-failed",
      retries: 3,
      status: "unreachable",
    });
    expect(line).toContain("event=first-send-failed");
    expect(line).toContain("retries=3");
  });

  it("不记凭据或端点地址：只记工作区 id 与失败语义", () => {
    const line = formatModelReadinessDiagnostic({
      ...base,
      explicitEndpoint: true,
      error: "Workspace model runtime is unreachable",
    });
    expect(line).not.toContain("http");
    expect(line).not.toContain("127.0.0.1");
    expect(line).not.toContain("Bearer");
    expect(line).not.toContain("token=");
  });
});

describe("logModelReadinessDiagnostic", () => {
  it("经注入 writer 写出同一行（测试与现场同一条格式化路径）", () => {
    const lines: string[] = [];
    logModelReadinessDiagnostic({ ...base, error: "boom" }, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("[model-readiness] event=prepare-not-ready workspace=ws_abc123 error=boom");
  });
});
