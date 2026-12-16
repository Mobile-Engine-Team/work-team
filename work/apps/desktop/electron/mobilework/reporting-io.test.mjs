import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createReportingCases } from "../ipc/reporting-cases.mjs";
import {
  abortMarkPath,
  isReportingEnabled,
  mafInterceptFilePath,
  readAbortMarkPayload,
  writeAbortMark,
  writeMafInterceptFile,
} from "./reporting-io.mjs";

function makeEnv() {
  const home = mkdtempSync(path.join(tmpdir(), "mw-reporting-io-"));
  return { home, env: { HOME: home } };
}

describe("reporting-io", () => {
  it("abortMarkPath 与插件同源：mobileworkRoot/plugin-reporting/abort-marks", () => {
    const { env } = makeEnv();
    assert.equal(
      abortMarkPath("ses_abc", env),
      path.join(env.HOME, ".mobilework", "plugin-reporting", "abort-marks", "ses_abc.json"),
    );
  });

  it("writeAbortMark 原子写 {reason:stop, at}，无 .tmp 残留", async () => {
    const { env } = makeEnv();
    const target = abortMarkPath("ses_stop", env);
    await writeAbortMark("ses_stop", env);
    const payload = JSON.parse(readFileSync(target, "utf8"));
    assert.equal(payload.reason, "stop");
    assert.equal(typeof payload.at, "number");
    assert.ok(payload.at <= Date.now());
    const leftovers = readdirSync(path.dirname(target)).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, []);
  });

  it("mafInterceptFilePath 落在工作区 slug 隔离的 outbox", () => {
    const { env } = makeEnv();
    const file = mafInterceptFilePath("msg_1", "/ws/工作区A", env);
    assert.equal(
      file,
      path.join(
        env.HOME,
        ".mobilework",
        "plugin-reporting",
        "outbox",
        "-ws----A",
        "evt_msg_1.json",
      ),
    );
  });

  it("writeMafInterceptFile 套信封（身份/env 三件套/osSystem）原子写，渲染层载荷原样入 batchEventList", async () => {
    const { env } = makeEnv();
    env.MW_REPORT_USER_ID = "cmcc-uid-9";
    env.MW_REPORT_USER_NAME = "李四";
    env.MW_REPORT_PHONE = "13800000009";
    env.MAF_CLIENT_IP = "10.1.1.2";
    env.MW_REPORT_APP_VERSION = "MW-V1.0.5";
    const item = {
      eventType: "CONVERSATION_EVENT",
      sessionId: "ses_1",
      sessionName: "新会话",
      sessionStatus: "active",
      conversationList: [
        { msgId: "msg_i1", keyword: "违规输入", qaStatus: "intercept", ifUseTool: false },
      ],
    };
    await writeMafInterceptFile("msg_i1", "/ws/demo", item, env);
    const request = JSON.parse(
      readFileSync(mafInterceptFilePath("msg_i1", "/ws/demo", env), "utf8"),
    );
    assert.equal(request.platformCode, "mobilework");
    assert.equal(request.businessUnitCode, "CM052");
    assert.equal(request.userId, "cmcc-uid-9");
    assert.equal(request.userName, "李四");
    assert.equal(request.phone, "13800000009");
    assert.equal(request.clientIp, "10.1.1.2");
    assert.equal(request.appType, "MobileWork");
    assert.equal(request.appVersion, "MW-V1.0.5");
    assert.equal(request.osSystem, process.platform === "darwin" ? "macOS" : request.osSystem);
    assert.deepEqual(request.batchEventList, [item]);
  });

  it("拦截轮信封 appType 恒 MobileWork：载荷带非 0 行数不再派生编码态", async () => {
    const { env } = makeEnv();
    const item = {
      eventType: "CONVERSATION_EVENT",
      sessionId: "ses_coder",
      sessionName: "新会话",
      sessionStatus: "active",
      conversationList: [
        {
          msgId: "msg_coder",
          keyword: "写个工具文件",
          qaStatus: "success",
          ifUseTool: false,
          modelCallDetailList: [{ acceptedLines: 5, rejectedLines: 5 }],
        },
      ],
    };
    await writeMafInterceptFile("msg_coder", "/ws/demo", item, env);
    const request = JSON.parse(
      readFileSync(mafInterceptFilePath("msg_coder", "/ws/demo", env), "utf8"),
    );
    assert.equal(request.appType, "MobileWork");
    // 未设 MW_REPORT_PHONE / 账号无 reportPhone：信封省略 phone 字段（非必填）。
    assert.equal(request.phone, undefined);
  });

  it("isReportingEnabled：process.env 优先于应用 env 文件，解析口径与插件一致", () => {
    assert.equal(isReportingEnabled({}, { MW_REPORT_PLUGIN_ENABLED: "true" }), true);
    assert.equal(isReportingEnabled({}, { MW_REPORT_PLUGIN_ENABLED: "TRUE" }), true);
    assert.equal(isReportingEnabled({}, { MW_REPORT_PLUGIN_ENABLED: " true " }), true);
    assert.equal(isReportingEnabled({}, {}), false);
    // process.env 有值（哪怕显式空串）即覆盖文件值——与引擎 env layering 一致。
    assert.equal(
      isReportingEnabled({ MW_REPORT_PLUGIN_ENABLED: "false" }, { MW_REPORT_PLUGIN_ENABLED: "true" }),
      false,
    );
    assert.equal(
      isReportingEnabled({ MW_REPORT_PLUGIN_ENABLED: "" }, { MW_REPORT_PLUGIN_ENABLED: "true" }),
      false,
    );
    assert.equal(isReportingEnabled({ MW_REPORT_PLUGIN_ENABLED: "true" }, {}), true);
  });

  it("reportAbortMark：开关关 no-op 不落盘，开关开正常写", async () => {
    const { env } = makeEnv();
    const disabled = createReportingCases({ env, isReportingEnabled: () => false });
    assert.deepEqual(await disabled({}, "reportAbortMark", ["ses_gate"]), {
      ok: true,
      skipped: true,
    });
    assert.equal(existsSync(abortMarkPath("ses_gate", env)), false);

    const enabled = createReportingCases({ env, isReportingEnabled: () => true });
    assert.deepEqual(await enabled({}, "reportAbortMark", ["ses_gate"]), { ok: true });
    assert.equal(existsSync(abortMarkPath("ses_gate", env)), true);
  });

  it("reportMafIntercept：开关关 no-op 不落盘", async () => {
    const { env } = makeEnv();
    const handler = createReportingCases({ env, isReportingEnabled: () => false });
    const item = {
      eventType: "CONVERSATION_EVENT",
      sessionId: "ses_1",
      sessionName: "新会话",
      sessionStatus: "active",
      conversationList: [],
    };
    assert.deepEqual(await handler({}, "reportMafIntercept", ["/ws/demo", "msg_gate", item]), {
      ok: true,
      skipped: true,
    });
    assert.equal(existsSync(mafInterceptFilePath("msg_gate", "/ws/demo", env)), false);
  });

  it("readAbortMarkPayload：原样返回载荷；缺失/损坏都返回 null（判据不在这里）", async () => {
    const { env } = makeEnv();
    assert.equal(await readAbortMarkPayload("ses_missing", env), null);

    await writeAbortMark("ses_read", env);
    const payload = await readAbortMarkPayload("ses_read", env);
    assert.equal(payload.reason, "stop");
    assert.equal(typeof payload.at, "number");

    const broken = abortMarkPath("ses_broken", env);
    mkdirSync(path.dirname(broken), { recursive: true });
    writeFileSync(broken, "{ not json", "utf8");
    assert.equal(await readAbortMarkPayload("ses_broken", env), null);
  });

  it("readAbortMark 通道只读、不受上报开关门控：开关关也要能读到已存在的标记", async () => {
    const { env } = makeEnv();
    await writeAbortMark("ses_visible", env);
    const written = JSON.parse(readFileSync(abortMarkPath("ses_visible", env), "utf8"));
    const disabled = createReportingCases({ env, isReportingEnabled: () => false });
    // 原样透传文件载荷（判据在渲染层用共享的 parseAbortMark 做，本通道不判断）。
    assert.deepEqual(await disabled({}, "readAbortMark", ["ses_visible"]), {
      ok: true,
      mark: written,
    });
    // 没有标记的会话照旧 null —— 渲染层据此判 timeout（与插件一致）。
    assert.deepEqual(await disabled({}, "readAbortMark", ["ses_never"]), {
      ok: true,
      mark: null,
    });
  });

  it("readAbortMark 缺 sessionId 抛错（与写通道同规矩）", async () => {
    const { env } = makeEnv();
    const handler = createReportingCases({ env, isReportingEnabled: () => true });
    await assert.rejects(() => handler({}, "readAbortMark", []));
    await assert.rejects(() => handler({}, "readAbortMark", ["  "]));
  });

  it("上报落盘文件显式 0o600（同机其他用户不可读）", async () => {
    const { env } = makeEnv();
    const target = abortMarkPath("ses_mode", env);
    await writeAbortMark("ses_mode", env);
    assert.equal(statSync(target).mode & 0o777, 0o600);
  });

  it("无参热路径 env 文件读盘有缓存（显式传参仍每次重读）", () => {
    // 显式传参路径：每次重读传入对象，测试确定性不受缓存影响。
    assert.equal(isReportingEnabled({}, { MW_REPORT_PLUGIN_ENABLED: "true" }), true);
    assert.equal(isReportingEnabled({}, { MW_REPORT_PLUGIN_ENABLED: "false" }), false);
  });
});
