// 壳文档 CSP（Report-Only）策略与挂载判定单测（纯模块，不依赖 Electron）。
// 运行：node --test apps/desktop/electron/security/shell-csp.test.mjs

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  SHELL_CSP_REPORT_ONLY,
  applyShellCspReportOnly,
  shouldApplyShellCsp,
} from "./shell-csp.mjs";

describe("SHELL_CSP_REPORT_ONLY 策略内容", () => {
  it("是报告模式策略，核心指令齐全且不含 enforce-only 放宽项", () => {
    assert.match(SHELL_CSP_REPORT_ONLY, /default-src 'self'/);
    assert.match(SHELL_CSP_REPORT_ONLY, /script-src 'self'/);
    assert.match(SHELL_CSP_REPORT_ONLY, /object-src 'none'/);
    assert.match(SHELL_CSP_REPORT_ONLY, /base-uri 'self'/);
    assert.match(SHELL_CSP_REPORT_ONLY, /form-action 'none'/);
    assert.doesNotMatch(SHELL_CSP_REPORT_ONLY, /unsafe-eval/);
  });

  it("保留现状所需能力（inline style / loopback 与远端 connect / 预览 frame / media）", () => {
    assert.match(SHELL_CSP_REPORT_ONLY, /style-src 'self' 'unsafe-inline'/);
    assert.match(SHELL_CSP_REPORT_ONLY, /connect-src [^;]*http: [^;]*https: [^;]*ws: [^;]*wss:/);
    assert.match(SHELL_CSP_REPORT_ONLY, /frame-src [^;]*blob:/);
    assert.match(SHELL_CSP_REPORT_ONLY, /media-src [^;]*blob:/);
    assert.match(SHELL_CSP_REPORT_ONLY, /img-src [^;]*mobilework-case:/);
  });
});

describe("shouldApplyShellCsp", () => {
  it("只对 HTML 文档生效", () => {
    assert.equal(shouldApplyShellCsp("/x/app-dist/index.html"), true);
    assert.equal(shouldApplyShellCsp("C:\\app-dist\\overlay.HTML"), true);
    assert.equal(shouldApplyShellCsp("/x/assets/app-abc.js"), false);
    assert.equal(shouldApplyShellCsp(""), false);
    assert.equal(shouldApplyShellCsp(null), false);
  });
});

describe("applyShellCspReportOnly", () => {
  it("HTML 响应加 Report-Only 头，保留原状态/正文/既有头", async () => {
    const original = new Response("<html></html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" },
    });
    const applied = applyShellCspReportOnly(original, "/app-dist/index.html");
    assert.equal(applied.status, 200);
    assert.equal(applied.headers.get("Content-Security-Policy-Report-Only"), SHELL_CSP_REPORT_ONLY);
    // 不得出现强制模式头（本轮只报告）。
    assert.equal(applied.headers.get("Content-Security-Policy"), null);
    assert.equal(applied.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(applied.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(await applied.text(), "<html></html>");
  });

  it("非 HTML 响应原样返回（不新增头）", () => {
    const original = new Response("body", { headers: { "Content-Type": "text/javascript" } });
    const applied = applyShellCspReportOnly(original, "/app-dist/assets/app.js");
    assert.equal(applied, original);
    assert.equal(applied.headers.get("Content-Security-Policy-Report-Only"), null);
  });

  it("HEAD（空正文）响应也能挂头", () => {
    const original = new Response(null, { status: 200, headers: { "Content-Type": "text/html" } });
    const applied = applyShellCspReportOnly(original, "/app-dist/overlay.html");
    assert.equal(applied.status, 200);
    assert.equal(applied.headers.get("Content-Security-Policy-Report-Only"), SHELL_CSP_REPORT_ONLY);
  });
});
