// feedback-report.mjs 单测：纯函数口径 + 暂存/打包/上传编排（全 DI，不触 electron）。
// 运行：pnpm --filter @mobilework/desktop test:feedback-report

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import { FormData as UndiciFormData, Response as UndiciResponse } from "undici";

import {
  CONVERSATIONS_STAGING_DIR,
  EXCEPTION_CONTEXT_STAGING_DIR,
  EXCEPTION_CONTEXT_ZIP_PATH,
  FEEDBACK_LOG_LIMIT_BYTES,
  FEEDBACK_IMAGE_MAX_BYTES,
  FEEDBACK_TEXT_ZIP_PATH,
  FeedbackReportError,
  REPORT_SYSTEM_NAMES,
  buildFeedbackSubmitPayload,
  buildFeedbackEngineLogDirs,
  buildFeedbackLogDirs,
  buildFeedbackZipBuffer,
  cancelFeedbackReport,
  clearFeedbackStagingDir,
  collectFeedbackLogFiles,
  feedbackStagingDirPath,
  feedbackZipFileName,
  prepareFeedbackStagingDir,
  readFeedbackExceptionContext,
  readFeedbackLogContent,
  resolveReportSystemName,
  saveFeedbackZipToDesktop,
  submitFeedbackReport,
  uploadFeedbackZip,
  writeFeedbackConversationLog,
  writeFeedbackExceptionContext,
  writeFeedbackImage,
} from "./feedback-report.mjs";

async function makeTempRoot() {
  return await mkdtemp(path.join(os.tmpdir(), "feedback-report-test-"));
}

function makeJsonResponse(body, status = 200) {
  return new UndiciResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("resolveReportSystemName", () => {
  it("Windows/macOS 取平台固定枚举值（产品只发这两个包）", () => {
    assert.equal(resolveReportSystemName("win32", "x64", { env: {}, existsImpl: () => false }), "win-x64");
    assert.equal(resolveReportSystemName("darwin", "arm64", { env: {}, existsImpl: () => false }), "mac-ARM64");
  });

  it("Linux 拼 `linux-<架构>-<包型>`，包型复用更新链路探测（AppImage/dpkg/rpm/回落）", () => {
    assert.equal(
      resolveReportSystemName("linux", "x64", { env: { APPIMAGE: "/opt/mobilework.AppImage" }, existsImpl: () => false }),
      "linux-amd64-AppImage",
    );
    assert.equal(
      resolveReportSystemName("linux", "arm64", { env: {}, existsImpl: (p) => p === "/var/lib/dpkg/status" }),
      "linux-arm64-deb",
    );
    assert.equal(
      resolveReportSystemName("linux", "x64", { env: {}, existsImpl: (p) => p === "/var/lib/rpm" }),
      "linux-amd64-rpm",
    );
    // 联调覆盖变量（MOBILEWORK_UPDATE_PACKAGE_TYPE）与探测不到时的 deb 回落都走同一份推导
    assert.equal(
      resolveReportSystemName("linux", "arm64", { env: { MOBILEWORK_UPDATE_PACKAGE_TYPE: "rpm" }, existsImpl: () => false }),
      "linux-arm64-rpm",
    );
    assert.equal(resolveReportSystemName("linux", "x64", { env: {}, existsImpl: () => false }), "linux-amd64-deb");
  });

  it("取值恒在云端枚举内；枚举外的平台返回空串（不送枚举外的值让整条意见被拒）", () => {
    for (const platform of ["win32", "darwin", "linux"]) {
      for (const arch of ["x64", "arm64", "ia32"]) {
        const value = resolveReportSystemName(platform, arch, { env: {}, existsImpl: () => false });
        assert.ok(REPORT_SYSTEM_NAMES.includes(value), `${platform}/${arch} → ${value} 不在枚举内`);
      }
    }
    assert.equal(resolveReportSystemName("freebsd", "x64", { env: {}, existsImpl: () => false }), "");
  });
});

describe("feedbackZipFileName", () => {
  it("按 SRS 命名规则生成 MobileWork-logs-YYYYMMDD-HHmmss.zip", () => {
    const name = feedbackZipFileName(new Date(2026, 8, 29, 16, 16, 37));
    assert.equal(name, "MobileWork-logs-20260929-161637.zip");
  });
});

describe("buildFeedbackSubmitPayload", () => {
  it("按初步设计方案 6.1 组装字段；版本三字段无来源时为空串", () => {
    const payload = buildFeedbackSubmitPayload({
      requestId: "fb-1",
      content: "客户端启动后页面无响应",
      feedbackType: "LOG",
      systemName: "Windows",
      productVersion: "MW-V1.0.9",
      identity: { userId: "10001", userName: "孙耀萱" },
    });
    assert.deepEqual(payload, {
      requestId: "fb-1",
      versionName: "MW-V1.0.9",
      versionType: "",
      versionPublishTime: "",
      versionPublisherName: "",
      systemName: "Windows",
      feedbackType: "LOG",
      content: "客户端启动后页面无响应",
      userId: "10001",
      userName: "孙耀萱",
    });
  });
});

describe("暂存目录", () => {
  it("prepare 幂等清空重建；write 按会话落 JSON；clear 后为空", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-a" });
      assert.ok(stagingDir.includes(path.join("feedback-report", "fb-a")));
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s1", content: '{"a":1}' });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s2", content: '{"b":2}' });
      const collected = await collectFeedbackLogFiles({ stagingDir });
      assert.equal(collected.files.length, 2);
      assert.ok(collected.files.every((f) => f.zipName.startsWith("chat/")));
      // 重复 prepare 清空旧内容（重试从干净状态开始）
      await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-a" });
      const after = await collectFeedbackLogFiles({ stagingDir });
      assert.equal(after.files.length, 0);
      await clearFeedbackStagingDir(stagingDir);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });


  it("requestId 路径段做安全替换（防目录穿越），空串与纯点段拒绝", () => {
    const p = feedbackStagingDirPath("/data", "../../evil");
    assert.ok(!p.includes(`feedback-report${path.sep}..${path.sep}`));
    assert.ok(p.includes("feedback-report"));
    for (const requestId of ["", ".", "..", "..."]) {
      assert.throws(
        () => feedbackStagingDirPath("/data", requestId),
        (error) => error instanceof FeedbackReportError && error.code === "invalid_request_id",
        `requestId=${JSON.stringify(requestId)} 必须拒绝`,
      );
    }
    // 纯点段若放行，prepareFeedbackStagingDir 的 rm 会删到 userData / feedback-report 根
    assert.equal(feedbackStagingDirPath("/data", "fb-1"), path.join("/data", "feedback-report", "fb-1"));
    assert.equal(feedbackStagingDirPath("/data", ".._.."), path.join("/data", "feedback-report", ".._.."));
  });

  it("prepare 顺带清扫 24h 前的陈旧暂存目录，保留新鲜目录（进程崩溃残留兜底）", async () => {
    const root = await makeTempRoot();
    try {
      const staleDir = path.join(root, "feedback-report", "stale-id");
      const freshDir = path.join(root, "feedback-report", "fresh-id");
      await mkdir(staleDir, { recursive: true });
      await mkdir(freshDir, { recursive: true });
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await utimes(staleDir, old, old);
      await prepareFeedbackStagingDir({ userDataDir: root, requestId: "current-id" });
      await assert.rejects(statStaging(root, "stale-id"));
      await assert.doesNotReject(statStaging(root, "fresh-id"));
      await assert.doesNotReject(statStaging(root, "current-id"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("collectFeedbackLogFiles", () => {
  it("目录缺失按空处理；单文件损坏计入 skipped", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "main.log"), "hello");
      const collected = await collectFeedbackLogFiles({
        logDirs: [
          { absPath: logsDir, zipPrefix: "app-logs" },
          { absPath: path.join(root, "not-exist"), zipPrefix: "engine-logs" },
        ],
      });
      assert.equal(collected.files.length, 1);
      assert.equal(collected.files[0].zipName, "app-logs/main.log");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("目录预算：超出预算的旧文件被淘汰进 skipped（新到旧保留）", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "old.log"), "o".repeat(60));
      await writeFile(path.join(logsDir, "mid.log"), "m".repeat(60));
      await writeFile(path.join(logsDir, "new.log"), "n".repeat(60));
      const base = Date.parse("2026-09-29T08:00:00Z");
      await utimes(path.join(logsDir, "old.log"), new Date(base), new Date(base));
      await utimes(path.join(logsDir, "mid.log"), new Date(base + 1000), new Date(base + 1000));
      await utimes(path.join(logsDir, "new.log"), new Date(base + 2000), new Date(base + 2000));
      const collected = await collectFeedbackLogFiles({
        logDirs: [{ absPath: logsDir, zipPrefix: "app-logs" }],
        logDirBudgetBytes: 150, // 只装得下 mid+new，old 被淘汰
      });
      assert.deepEqual(collected.files.map((f) => f.zipName).sort(), ["app-logs/mid.log", "app-logs/new.log"]);
      assert.ok(collected.skipped.some((s) => s.path === "app-logs/old.log" && s.reason === "dir_budget_exceeded"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("对话日志预算：超预算的旧会话整体淘汰，不截断 JSON", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-budget" });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s-old", content: JSON.stringify({ messages: "x".repeat(80) }) });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s-new", content: JSON.stringify({ messages: "y".repeat(80) }) });
      const base = Date.parse("2026-09-29T08:00:00Z");
      await utimes(path.join(stagingDir, CONVERSATIONS_STAGING_DIR, "s-old.json"), new Date(base), new Date(base));
      await utimes(path.join(stagingDir, CONVERSATIONS_STAGING_DIR, "s-new.json"), new Date(base + 1000), new Date(base + 1000));
      const collected = await collectFeedbackLogFiles({ stagingDir, conversationsBudgetBytes: 100 });
      assert.deepEqual(collected.files.map((f) => f.zipName).sort(), ["chat/s-new.json"]);
      assert.ok(collected.skipped.some((s) => s.path === "chat/s-old.json" && s.reason === "conversation_budget_exceeded"));
      // 会话文件不做尾部截断（JSON 结构完整性优先）
      assert.ok(collected.files.every((f) => !f.truncated));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("尾部截断：truncated 文件只保留尾部且丢弃切开的首行", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "big.log"), "header-line\n" + "x".repeat(50) + "\n" + "tail-line\n");
      const collected = await collectFeedbackLogFiles({
        logDirs: [{ absPath: logsDir, zipPrefix: "app-logs" }],
        fileTailLimitBytes: 20, // 尾部 20 字节落在 x 连续段中间，首行被切开
      });
      assert.equal(collected.files.length, 1);
      assert.equal(collected.files[0].truncated, true);
      const { content, truncated } = await readFeedbackLogContent(collected.files[0]);
      assert.equal(truncated, true);
      const text = new TextDecoder().decode(content);
      assert.ok(!text.startsWith("header-line"));
      assert.ok(!text.includes("header-line"));
      assert.ok(text.endsWith("tail-line\n"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("数据上报日志（runtime/reporting-logs）", () => {
  it("目录装配：分区前缀固定；reporting 排在 engine/router 之前（总预算裁剪时最后才轮到它）；空路径跳过", () => {
    const dirs = buildFeedbackLogDirs({
      appLogDir: "/u/logs",
      reportingLogDir: "/h/.mobilework/plugin-reporting",
      engineLogDirs: [
        { dir: "/u/logs/engine", recursive: true },
        "/x/opencode/log",
      ],
    });
    assert.deepEqual(dirs, [
      { absPath: "/u/logs", zipPrefix: "runtime/app-logs" },
      { absPath: "/h/.mobilework/plugin-reporting", zipPrefix: "runtime/reporting-logs" },
      { absPath: "/u/logs/engine", zipPrefix: "runtime/engine-logs", recursive: true },
      { absPath: "/x/opencode/log", zipPrefix: "runtime/engine-logs", recursive: false },
    ]);
    // 引擎未起 / 路由未就绪（空串）时不产生空目录项；app 与数据上报日志始终在内。
    assert.deepEqual(
      buildFeedbackLogDirs({ appLogDir: "/u/logs", engineLogDirs: ["", { dir: "  " }] }),
      [{ absPath: "/u/logs", zipPrefix: "runtime/app-logs" }],
    );
  });

  it("递归目录：托管引擎日志根下钻收集（含沙箱审批/审计记录），相对路径原样进 ZIP", async () => {
    const root = await makeTempRoot();
    try {
      const engineDir = path.join(root, "logs", "engine");
      await mkdir(path.join(engineDir, "production", "server", "sdk", "audit"), { recursive: true });
      await mkdir(path.join(engineDir, "production", "server", "sdk"), { recursive: true });
      await writeFile(path.join(engineDir, "maf-engine.log"), "maf\n");
      await writeFile(path.join(engineDir, "production", "server", "sdk", "backend--1.ndjson"), "{}\n");
      await writeFile(
        path.join(engineDir, "production", "server", "sdk", "audit", "approval--1.ndjson"),
        '{"kind":"choice","choice":"trustOnce"}\n',
      );
      const collected = await collectFeedbackLogFiles({
        logDirs: [{ absPath: engineDir, zipPrefix: "runtime/engine-logs", recursive: true }],
      });
      assert.deepEqual(
        collected.files.map((f) => f.zipName).sort(),
        [
          "runtime/engine-logs/maf-engine.log",
          "runtime/engine-logs/production/server/sdk/audit/approval--1.ndjson",
          "runtime/engine-logs/production/server/sdk/backend--1.ndjson",
        ],
      );
      // 未标 recursive 的目录仍只收顶层——旧 opencode 引擎日志布局行为不变。
      const flat = await collectFeedbackLogFiles({
        logDirs: [{ absPath: engineDir, zipPrefix: "runtime/engine-logs" }],
      });
      assert.deepEqual(flat.files.map((f) => f.zipName), ["runtime/engine-logs/maf-engine.log"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("只收顶层文件：report-trace.log 与轮转备份进包，outbox/abort-marks/model-raw 子目录不进包", async () => {
    const root = await makeTempRoot();
    try {
      const reportingDir = path.join(root, "plugin-reporting");
      await mkdir(path.join(reportingDir, "outbox", "ws-slug"), { recursive: true });
      await mkdir(path.join(reportingDir, "abort-marks"), { recursive: true });
      await mkdir(path.join(reportingDir, "model-raw", "ses_1"), { recursive: true });
      await writeFile(path.join(reportingDir, "report-trace.log"), '{"scope":"mobilework-report"}\n');
      await writeFile(path.join(reportingDir, "report-trace.log.1"), "rotated\n");
      await writeFile(path.join(reportingDir, "outbox", "ws-slug", "evt_1.json"), '{"payload":"含用户文本"}');
      await writeFile(path.join(reportingDir, "abort-marks", "ses_1.json"), "{}");
      await writeFile(path.join(reportingDir, "model-raw", "ses_1", "raw.json"), "{}");
      const collected = await collectFeedbackLogFiles({
        logDirs: buildFeedbackLogDirs({
          appLogDir: path.join(root, "no-app-logs"),
          reportingLogDir: reportingDir,
        }),
      });
      assert.deepEqual(
        collected.files.map((f) => f.zipName).sort(),
        ["runtime/reporting-logs/report-trace.log", "runtime/reporting-logs/report-trace.log.1"],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("端到端：数据上报日志进 ZIP 并出现在 manifest.files", async () => {
    const root = await makeTempRoot();
    try {
      const reportingDir = path.join(root, "plugin-reporting");
      await mkdir(path.join(reportingDir, "outbox", "ws-slug"), { recursive: true });
      await writeFile(path.join(reportingDir, "report-trace.log"), "trace-line\n");
      await writeFile(path.join(reportingDir, "outbox", "ws-slug", "evt_1.json"), '{"payload":"含用户文本"}');
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-reporting" });
      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-reporting",
        logDirs: buildFeedbackLogDirs({
          appLogDir: path.join(root, "no-app-logs"),
          reportingLogDir: reportingDir,
        }),
        stagingDir,
        productVersion: "MW-V1.0.13",
        systemName: "win-x64",
        feedbackType: "LOG",
      });
      const unzipped = unzipSync(zip.buffer);
      assert.ok("runtime/reporting-logs/report-trace.log" in unzipped);
      assert.ok(!("runtime/reporting-logs/outbox/ws-slug/evt_1.json" in unzipped));
      const manifest = JSON.parse(new TextDecoder().decode(unzipped["manifest.json"]));
      assert.ok(manifest.files.some((f) => f.path === "runtime/reporting-logs/report-trace.log"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("buildFeedbackZipBuffer", () => {
  it("打包含 manifest、runtime 日志、chat 对话、feedback.txt 与图片，可解包验证", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "main.log"), "main-log-content");
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-zip" });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s9", content: '{"messages":[]}' });
      await writeFeedbackImage({ stagingDir, name: "image-1.jpg", bytes: new Uint8Array([1, 2, 3]) });

      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-zip",
        logDirs: [{ absPath: logsDir, zipPrefix: "runtime/app-logs" }],
        stagingDir,
        productVersion: "MW-V1.0.9",
        systemName: "Windows",
        feedbackType: "LOG",
        content: "页面卡死",
        now: new Date(2026, 8, 29, 12, 0, 0),
      });
      assert.equal(zip.fileName, "MobileWork-logs-20260929-120000.zip");
      const unzipped = unzipSync(zip.buffer);
      assert.ok("manifest.json" in unzipped);
      assert.ok("runtime/app-logs/main.log" in unzipped);
      assert.ok("chat/s9.json" in unzipped);
      assert.ok(FEEDBACK_TEXT_ZIP_PATH in unzipped);
      assert.equal(new TextDecoder().decode(unzipped[FEEDBACK_TEXT_ZIP_PATH]), "页面卡死");
      assert.deepEqual([...unzipped["feedback/image/image-1.jpg"]], [1, 2, 3]);
      const manifest = JSON.parse(new TextDecoder().decode(unzipped["manifest.json"]));
      assert.equal(manifest.schema, "mobilework-feedback-report/v1");
      assert.equal(manifest.requestId, "fb-zip");
      assert.equal(manifest.app.feedbackType, "LOG");
      assert.ok(manifest.files.some((f) => f.path === FEEDBACK_TEXT_ZIP_PATH));
      assert.ok(manifest.files.some((f) => f.path === "feedback/image/image-1.jpg"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("打包期总预算降级：先丢 router-logs 再 engine-logs，淘汰记入 manifest.skipped", async () => {
    const root = await makeTempRoot();
    try {
      const appDir = path.join(root, "app");
      const engineDir = path.join(root, "engine");
      const routerDir = path.join(root, "router");
      await mkdir(appDir, { recursive: true });
      await mkdir(engineDir, { recursive: true });
      await mkdir(routerDir, { recursive: true });
      await writeFile(path.join(appDir, "a1.log"), "a".repeat(30));
      await writeFile(path.join(engineDir, "e1.log"), "e".repeat(30));
      await writeFile(path.join(routerDir, "r1.log"), "r".repeat(30));
      await writeFile(path.join(routerDir, "r2.log"), "s".repeat(30));
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-pack" });
      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-pack",
        logDirs: [
          { absPath: appDir, zipPrefix: "runtime/app-logs" },
          { absPath: engineDir, zipPrefix: "runtime/engine-logs" },
          { absPath: routerDir, zipPrefix: "runtime/router-logs" },
        ],
        stagingDir,
        productVersion: "MW-V1.0.9",
        systemName: "Windows",
        feedbackType: "LOG",
        logTotalBudgetBytes: 70, // 只装得下 app+engine；router 两个都丢
      });
      const unzipped = unzipSync(zip.buffer);
      assert.ok("runtime/app-logs/a1.log" in unzipped);
      assert.ok("runtime/engine-logs/e1.log" in unzipped);
      assert.ok(!("runtime/router-logs/r1.log" in unzipped));
      assert.ok(!("runtime/router-logs/r2.log" in unzipped));
      const manifest = JSON.parse(new TextDecoder().decode(unzipped["manifest.json"]));
      const skippedRouter = manifest.skipped.filter((s) => s.path.startsWith("runtime/router-logs/"));
      assert.equal(skippedRouter.length, 2);
      assert.ok(skippedRouter.every((s) => s.reason === "pack_budget_exceeded"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("截尾文件进 zip：manifest 标 truncated 且包内为尾部内容", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "big.log"), "header-line\n" + "x".repeat(50) + "\n" + "tail-line\n");
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-tail" });
      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-tail",
        logDirs: [{ absPath: logsDir, zipPrefix: "runtime/app-logs" }],
        stagingDir,
        productVersion: "v",
        systemName: "Windows",
        feedbackType: "LOG",
        fileTailLimitBytes: 20,
      });
      const unzipped = unzipSync(zip.buffer);
      const text = new TextDecoder().decode(unzipped["runtime/app-logs/big.log"]);
      assert.equal(text, "tail-line\n");
      const manifest = JSON.parse(new TextDecoder().decode(unzipped["manifest.json"]));
      const entry = manifest.files.find((f) => f.path === "runtime/app-logs/big.log");
      assert.ok(entry);
      assert.equal(entry.truncated, true);
      assert.equal(entry.bytes, "tail-line\n".length);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("压缩后体积仍超上限时抛 too_large（防御分支，文案可操作）", async () => {
    const root = await makeTempRoot();
    try {
      const logsDir = path.join(root, "logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "a.log"), "0123456789".repeat(10));
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-limit" });
      await assert.rejects(
        buildFeedbackZipBuffer({
          requestId: "fb-limit",
          logDirs: [{ absPath: logsDir, zipPrefix: "runtime/app-logs" }],
          stagingDir,
          productVersion: "v",
          systemName: "Windows",
          feedbackType: "LOG",
          zipLimitBytes: 32,
        }),
        (error) => error instanceof FeedbackReportError && error.code === "too_large",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("无日志无对话时仍产出最小 ZIP：manifest + feedback/feedback.txt", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-min" });
      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-min",
        logDirs: [],
        stagingDir,
        includeConversations: false,
        productVersion: "v",
        systemName: "MobileWork",
        feedbackType: "PROBLEM",
        content: "仅意见",
      });
      const unzipped = unzipSync(zip.buffer);
      assert.deepEqual(Object.keys(unzipped).sort(), [FEEDBACK_TEXT_ZIP_PATH, "manifest.json"].sort());
      assert.equal(new TextDecoder().decode(unzipped[FEEDBACK_TEXT_ZIP_PATH]), "仅意见");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("未勾选日志但选了图片：图片仍进 feedback/image/（不被日志开关连坐）", async () => {
    const root = await makeTempRoot();
    try {
      const requestId = "fb-img-only";
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId });
      await writeFeedbackImage({ stagingDir, name: "image-1.jpg", bytes: new Uint8Array([1, 2, 3]) });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s1", content: '{"messages":[]}' });
      /** @type {FormData | null} */
      let body = null;
      await submitFeedbackReport({
        requestId,
        mode: "upload",
        content: "只有图片没有日志",
        includeRuntimeLogs: false,
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "v",
        systemName: "MobileWork",
        submitUrl: "https://gw.example/feedback/submit",
        fetchImpl: async (_url, init) => {
          // 被测代码只会用表单提交；这里按注入契约取值。
          body = /** @type {FormData} */ (init.body);
          return makeJsonResponse({ feedbackId: 5 });
        },
      });
      if (!body) throw new Error("反馈提交没有携带表单");
      const zipPart = /** @type {Blob} */ (body.get("file"));
      const unzipped = unzipSync(new Uint8Array(await zipPart.arrayBuffer()));
      assert.ok("feedback/image/image-1.jpg" in unzipped, "图片必须进包");
      assert.ok(!("chat/s1.json" in unzipped), "未勾选对话日志时 chat/ 不参与打包");
      assert.equal(new TextDecoder().decode(unzipped[FEEDBACK_TEXT_ZIP_PATH]), "只有图片没有日志");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writeFeedbackImage：空内容/超单张上限/超张数上限防御拒绝", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-img" });
      await assert.rejects(
        writeFeedbackImage({ stagingDir, name: "a.jpg", bytes: new Uint8Array(0) }),
        (error) => error instanceof FeedbackReportError && error.code === "invalid_image",
      );
      await assert.rejects(
        writeFeedbackImage({ stagingDir, name: "a.jpg", bytes: new Uint8Array(FEEDBACK_IMAGE_MAX_BYTES + 1) }),
        (error) => error instanceof FeedbackReportError && error.code === "image_too_large",
      );
      for (let i = 0; i < 6; i += 1) {
        await writeFeedbackImage({ stagingDir, name: `img-${i}.jpg`, bytes: new Uint8Array([i + 1]) });
      }
      await assert.rejects(
        writeFeedbackImage({ stagingDir, name: "img-6.jpg", bytes: new Uint8Array([9]) }),
        (error) => error instanceof FeedbackReportError && error.code === "too_many_images",
      );
      // 目录穿越文件名被安全化后仍落在 image 目录内（不以路径片段逃逸）
      await rm(path.join(stagingDir, "image", "img-0.jpg"));
      const escaped = await writeFeedbackImage({ stagingDir, name: "../evil.jpg", bytes: new Uint8Array([7]) });
      assert.equal(path.dirname(escaped.filePath), path.join(stagingDir, "image"));
      // 纯点段会被 path.join 归一化到上级（image 目录本身 / 暂存根），必须拒绝
      for (const name of [".", ".."]) {
        await assert.rejects(
          writeFeedbackImage({ stagingDir, name, bytes: new Uint8Array([1]) }),
          (error) => error instanceof FeedbackReportError && error.code === "invalid_image_name",
          `name=${JSON.stringify(name)} 必须拒绝`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("saveFeedbackZipToDesktop", () => {
  it("desktopDir 为空抛 desktop_unavailable", async () => {
    await assert.rejects(
      saveFeedbackZipToDesktop({ buffer: new Uint8Array([1]), fileName: "a.zip", desktopDir: "" }),
      (error) => error instanceof FeedbackReportError && error.code === "desktop_unavailable",
    );
  });

  it("desktopDir 不存在时先建目录再落盘", async () => {
    const root = await makeTempRoot();
    try {
      const desktopDir = path.join(root, "missing", "Desktop");
      const target = await saveFeedbackZipToDesktop({
        buffer: new Uint8Array([1, 2, 3]),
        fileName: "MobileWork-logs-test.zip",
        desktopDir,
      });
      assert.equal(target, path.join(desktopDir, "MobileWork-logs-test.zip"));
      const saved = await readFile(target);
      assert.deepEqual([...saved], [1, 2, 3]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("submitFeedbackReport", () => {
  it("mode=desktop 落盘桌面且不发起网络请求", async () => {
    const root = await makeTempRoot();
    let fetchCalled = false;
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-d" });
      await writeFeedbackConversationLog({ stagingDir, sessionId: "s1", content: "{}" });
      // 不预创建 desktopDir（回归守护：桌面目录不存在时先 mkdir 兜底再落盘，
      // 而不是 writeFile ENOENT——dev HOME 重定向后曾因此整链路报「一键上报失败」）。
      const desktopDir = path.join(root, "desktop");
      const result = await submitFeedbackReport({
        requestId: "fb-d",
        mode: "desktop",
        content: "问题",
        includeRuntimeLogs: true,
        includeConversationLogs: true,
        userDataDir: root,
        desktopDir,
        logDirs: [],
        productVersion: "v1",
        systemName: "Windows",
        fetchImpl: async () => {
          fetchCalled = true;
          return makeJsonResponse({});
        },
        now: new Date(2026, 8, 29, 8, 0, 0),
      });
      assert.equal(result.ok, true);
      assert.equal(result.mode, "desktop");
      assert.equal(fetchCalled, false);
      const saved = await readFile(result.savedPath);
      assert.ok(saved.byteLength > 0);
      // 终态清理：暂存目录已删除
      await assert.rejects(statStaging(root, "fb-d"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("mode=upload 走 multipart：feedback JSON + file 两个 part，返回 feedbackId", async () => {
    const root = await makeTempRoot();
    try {
      /** @type {{ url: string, init: { method?: string, headers: Record<string, string>, body: UndiciFormData } } | null} */
      let seen = null;
      const result = await submitFeedbackReport({
        requestId: "fb-u",
        mode: "upload",
        content: "页面卡死",
        includeRuntimeLogs: true,
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "MW-V1.0.9",
        systemName: "Windows",
        identity: { userId: "u1", userName: "测试" },
        authorization: "Bearer token-1",
        submitUrl: "https://gw.example/feedback/submit",
        fetchImpl: async (
          /** @type {string} */ url,
          /** @type {{ method?: string, headers: Record<string, string>, body: UndiciFormData }} */ init,
        ) => {
          seen = { url, init };
          return makeJsonResponse({ feedbackId: 10001 });
        },
        now: new Date(2026, 8, 29, 9, 30, 0),
      });
      assert.equal(result.ok, true);
      assert.equal(result.mode, "upload");
      assert.equal(result.feedbackId, 10001);
      assert.ok(seen);
      assert.equal(seen.url, "https://gw.example/feedback/submit");
      assert.equal(seen.init.method, "POST");
      assert.equal(seen.init.headers.authorization, "Bearer token-1");
      const form = /** @type {UndiciFormData} */ (seen.init.body);
      const feedbackPart = /** @type {Blob} */ (form.get("feedback"));
      assert.ok(feedbackPart instanceof Blob);
      assert.equal(feedbackPart.type, "application/json");
      const feedback = JSON.parse(await feedbackPart.text());
      assert.equal(feedback.requestId, "fb-u");
      assert.equal(feedback.feedbackType, "LOG");
      assert.equal(feedback.systemName, "Windows");
      const filePart = form.get("file");
      assert.ok(filePart instanceof Blob);
      assert.ok(typeof filePart === "object" && "name" in filePart);
      assert.match(String(filePart.name), /^MobileWork-logs-\d{8}-\d{6}\.zip$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("feedback part 以 application/json 编码上线（回归锁：字符串 append 会发 octet-stream，云端 415 拒收）", async () => {
    let received = "";
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        received = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ feedbackId: 1 }));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
    try {
      const address = /** @type {import("node:net").AddressInfo} */ (server.address());
      const result = await uploadFeedbackZip({
        submitUrl: `http://127.0.0.1:${address.port}/feedback/submit`,
        buffer: new Uint8Array([80, 75, 3, 4]),
        fileName: "MobileWork-logs-20261009-010203.zip",
        feedback: { requestId: "fb-wire" },
        authorization: null,
      });
      assert.equal(result.feedbackId, 1);
      assert.match(received, /name="feedback"[\s\S]{0,200}?content-type: application\/json/i);
      assert.match(received, /name="file"/);
    } finally {
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    }
  });

  it("HTTP 409 视为 requestId 幂等重复，按成功处理", async () => {
    const root = await makeTempRoot();
    try {
      const result = await submitFeedbackReport({
        requestId: "fb-dup",
        mode: "upload",
        content: "x",
        includeRuntimeLogs: true,
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "v1",
        systemName: "Windows",
        submitUrl: "https://gw.example/feedback/submit",
        fetchImpl: async () => new UndiciResponse("", { status: 409 }),
      });
      assert.equal(result.ok, true);
      assert.equal(result.feedbackId, null);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("上传挂死时按超时收口（network_error），不靠用户关弹窗", async () => {
    await assert.rejects(
      uploadFeedbackZip({
        submitUrl: "https://gw.example/feedback/submit",
        buffer: new Uint8Array([80, 75, 3, 4]),
        fileName: "MobileWork-logs-20261009-010203.zip",
        feedback: { requestId: "fb-timeout" },
        authorization: null,
        timeoutMs: 20,
        // 永不返回，只在信号中止时 reject（模拟网络黑洞）
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("The operation was aborted")));
          }),
      }),
      (error) => error instanceof FeedbackReportError && error.code === "network_error" && /超时/.test(error.message),
    );
  });

  it("显式 feedbackType=PROBLEM 覆盖勾选派生（任务级意见上报口径）", async () => {
    const root = await makeTempRoot();
    try {
      /** @type {Record<string, unknown> | null} */
      let seenFeedback = null;
      const result = await submitFeedbackReport({
        requestId: "fb-type",
        mode: "upload",
        content: "异常上报",
        includeRuntimeLogs: true, // 勾了日志：按设置页口径会派生成 LOG
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "v1",
        systemName: "MobileWork",
        feedbackType: "PROBLEM",
        submitUrl: "https://gw.example/feedback/submit",
        fetchImpl: async (
          /** @type {string} */ url,
          /** @type {{ body: UndiciFormData }} */ init,
        ) => {
          const part = /** @type {Blob} */ (init.body.get("feedback"));
          seenFeedback = JSON.parse(await part.text());
          return makeJsonResponse({ feedbackId: 9 });
        },
      });
      assert.equal(result.ok, true);
      assert.equal(seenFeedback?.feedbackType, "PROBLEM");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("4xx（非 409）按 request_rejected、5xx 按 server_error 分档", async () => {
    const root = await makeTempRoot();
    try {
      const base = {
        mode: /** @type {"upload" | "desktop"} */ ("upload"),
        content: "x",
        includeRuntimeLogs: true,
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "v1",
        systemName: "Windows",
        submitUrl: "https://gw.example/feedback/submit",
      };
      await assert.rejects(
        submitFeedbackReport({ ...base, requestId: "fb-400", fetchImpl: async () => new UndiciResponse("bad", { status: 400 }) }),
        (error) => error instanceof FeedbackReportError && error.code === "request_rejected",
      );
      await assert.rejects(
        submitFeedbackReport({ ...base, requestId: "fb-500", fetchImpl: async () => new UndiciResponse("oops", { status: 502 }) }),
        (error) => error instanceof FeedbackReportError && error.code === "server_error",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("网络异常按 network_error；未配置接口按 not_configured", async () => {
    const root = await makeTempRoot();
    try {
      const base = {
        mode: /** @type {"upload" | "desktop"} */ ("upload"),
        content: "x",
        includeRuntimeLogs: true,
        includeConversationLogs: false,
        userDataDir: root,
        logDirs: [],
        productVersion: "v1",
        systemName: "Windows",
      };
      await assert.rejects(
        submitFeedbackReport({
          ...base,
          requestId: "fb-net",
          submitUrl: "https://gw.example/feedback/submit",
          fetchImpl: async () => {
            throw new Error("ECONNREFUSED");
          },
        }),
        (error) => error instanceof FeedbackReportError && error.code === "network_error",
      );
      await assert.rejects(
        submitFeedbackReport({ ...base, requestId: "fb-nourl", submitUrl: null }),
        (error) => error instanceof FeedbackReportError && error.code === "not_configured",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("requestId 缺失抛 invalid_request_id；未运行的 cancel 返回 false", async () => {
    const root = await makeTempRoot();
    try {
      await assert.rejects(
        submitFeedbackReport({
          requestId: "",
          mode: "upload",
          content: "x",
          includeRuntimeLogs: true,
          includeConversationLogs: false,
          userDataDir: root,
          logDirs: [],
          productVersion: "v1",
          systemName: "Windows",
          submitUrl: "https://gw.example/feedback/submit",
        }),
        (error) => error instanceof FeedbackReportError && error.code === "invalid_request_id",
      );
      assert.equal(cancelFeedbackReport("not-running"), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function statStaging(root, requestId) {
  const { stat } = await import("node:fs/promises");
  return stat(path.join(root, "feedback-report", requestId));
}

describe("异常现场片段（SRS 4.2.6 BR-11/BR-12）", () => {
  const context = {
    schema: "mobilework-feedback-exception/v1",
    sessionId: "ses_abc123",
    workspaceId: "ws-001",
    turnKey: "msg_009",
    state: "failure",
    identity: "modelApiStatusFailed",
    code: "MW104050006",
    traceId: "1f0c2d3e-4a5b-6c7d-8e9f-0a1b2c3d4e5f",
    httpStatus: 502,
    retryAttempt: 2,
    occurredAt: 1761600000000,
  };

  it("写入时按白名单收敛并重算归因来源；读取可原样取回", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-exception" });
      await writeFeedbackExceptionContext({
        stagingDir,
        context: { ...context, origin: "client", cause: "不应进包" },
      });
      const parsed = await readFeedbackExceptionContext(stagingDir);
      assert.deepEqual(parsed, { ...context, origin: "upstream" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("片段不合法时拒绝写入（调用方据此终止上报）", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-exception-bad" });
      for (const bad of [
        { ...context, schema: "other/v1" },
        { ...context, state: "failed" },
        { ...context, traceId: "trace with space" },
        { ...context, httpStatus: 99 },
      ]) {
        await assert.rejects(
          writeFeedbackExceptionContext({ stagingDir, context: bad }),
          (error) => error instanceof FeedbackReportError && error.code === "invalid_exception_context",
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("打包进 feedback/exception-context.json 并出现在 manifest.files", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-exception-zip" });
      await writeFeedbackExceptionContext({ stagingDir, context });
      const zip = await buildFeedbackZipBuffer({
        requestId: "fb-exception-zip",
        logDirs: [],
        stagingDir,
        includeConversations: false,
        productVersion: "v",
        systemName: "MobileWork",
        feedbackType: "PROBLEM",
        content: "异常上报",
      });
      const unzipped = unzipSync(zip.buffer);
      const packed = JSON.parse(new TextDecoder().decode(unzipped[EXCEPTION_CONTEXT_ZIP_PATH]));
      assert.equal(packed.traceId, context.traceId);
      const manifest = JSON.parse(new TextDecoder().decode(unzipped["manifest.json"]));
      const entry = manifest.files.find((file) => file.path === EXCEPTION_CONTEXT_ZIP_PATH);
      assert.ok(entry);
      assert.equal(entry.bytes, unzipped[EXCEPTION_CONTEXT_ZIP_PATH].byteLength);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("暂存片段损坏时打包直接失败，不带着半截现场上传", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-exception-broken" });
      const dir = path.join(stagingDir, EXCEPTION_CONTEXT_STAGING_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "context.json"), "{not-json", "utf8");
      await assert.rejects(
        buildFeedbackZipBuffer({
          requestId: "fb-exception-broken",
          logDirs: [],
          stagingDir,
          includeConversations: false,
          productVersion: "v",
          systemName: "MobileWork",
          feedbackType: "PROBLEM",
          content: "异常上报",
        }),
        (error) => error instanceof FeedbackReportError && error.code === "invalid_exception_context",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("暂存片段存在但读不出来（目录占位）同样终止打包，不静默丢现场", async () => {
    const root = await makeTempRoot();
    try {
      const { stagingDir } = await prepareFeedbackStagingDir({ userDataDir: root, requestId: "fb-exception-unreadable" });
      const dir = path.join(stagingDir, EXCEPTION_CONTEXT_STAGING_DIR);
      await mkdir(path.join(dir, "context.json"), { recursive: true });
      await assert.rejects(
        buildFeedbackZipBuffer({
          requestId: "fb-exception-unreadable",
          logDirs: [],
          stagingDir,
          includeConversations: false,
          productVersion: "v",
          systemName: "MobileWork",
          feedbackType: "PROBLEM",
          content: "异常上报",
        }),
        (error) => error instanceof FeedbackReportError && error.code === "invalid_exception_context",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("引擎日志目录装配（账号口径）", () => {
  it("登录态：账号根递归收 + 共享根只收顶层；旧 opencode 布局殿后", () => {
    assert.deepEqual(
      buildFeedbackEngineLogDirs({
        accountEngineLogDir: "/h/.mobilework/users/acc/engine-logs",
        sharedEngineLogDir: "/u/logs/engine",
      }),
      [
        { dir: "/h/.mobilework/users/acc/engine-logs", recursive: true },
        { dir: "/u/logs/engine" },
      ],
    );
  });

  it("未登录：共享引擎日志根递归收；空值与空白跳过", () => {
    assert.deepEqual(
      buildFeedbackEngineLogDirs({ sharedEngineLogDir: "/u/logs/engine" }),
      [{ dir: "/u/logs/engine", recursive: true }],
    );
    assert.deepEqual(buildFeedbackEngineLogDirs({}), []);
  });

  it("收集：登录态补回共享树顶层的 MAF 送检日志，且不把共享树里的审计子目录带进包", async () => {
    const root = await makeTempRoot();
    try {
      const appLogDir = path.join(root, "logs");
      const sharedEngineDir = path.join(appLogDir, "engine");
      const accountEngineDir = path.join(root, "users", "acc", "engine-logs");
      await mkdir(path.join(sharedEngineDir, "production", "server", "sdk", "audit"), { recursive: true });
      await mkdir(accountEngineDir, { recursive: true });
      // 共享树顶层：不随账号分根的 MAF 送检日志（MAF_LOG_DIR 的落点）。
      await writeFile(path.join(sharedEngineDir, "maf-engine.log"), "maf-engine\n");
      // 共享树子目录：历史遗留的审计记录，登录态不应进包（账号根已有当前账号的）。
      await writeFile(
        path.join(sharedEngineDir, "production", "server", "sdk", "audit", "approval--shared.ndjson"),
        "{}\n",
      );
      await writeFile(path.join(accountEngineDir, "run.ndjson"), "{}\n");

      const dirs = buildFeedbackLogDirs({
        appLogDir,
        engineLogDirs: buildFeedbackEngineLogDirs({
          accountEngineLogDir: accountEngineDir,
          sharedEngineLogDir: sharedEngineDir,
        }),
      });
      const { files } = await collectFeedbackLogFiles({ logDirs: dirs });
      const engineFiles = files
        .map((file) => file.zipName)
        .filter((name) => name.startsWith("runtime/engine-logs/"))
        .sort();
      assert.deepEqual(engineFiles, [
        "runtime/engine-logs/maf-engine.log",
        "runtime/engine-logs/run.ndjson",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
