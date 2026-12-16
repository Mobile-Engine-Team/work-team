// 桌面壳高危能力路径 / 出网策略的单元测试（纯函数，不依赖 Electron）。
// 运行：node --test apps/desktop/electron/security/desktop-capability-policy.test.mjs

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DESKTOP_PATH_ACTION,
  comparablePathKey,
  createFetchOriginPolicy,
  createOneShotPathGrants,
  createPathAccessBroker,
  isLoopbackOrigin,
  isPathInsideAnyRoot,
  isPathInsideRoot,
  normalizeHttpOrigin,
  normalizePolicyPath,
  sensitivePathReason,
} from "./desktop-capability-policy.mjs";

const HOME = "/Users/tester";
const DATA_ROOT = "/Users/tester/Library/Application Support/MobileWork";
const WORKSPACE = "/Users/tester/Documents/ws-a";

describe("normalizePolicyPath", () => {
  it("只接受非空绝对路径并归一化", () => {
    assert.equal(normalizePolicyPath("/Users/tester/a/../b"), "/Users/tester/b");
    assert.equal(normalizePolicyPath("  /Users/tester/x  "), "/Users/tester/x");
  });
  it("拒绝相对路径、空值与非法类型（不做相对路径兜底）", () => {
    assert.equal(normalizePolicyPath("relative/path"), null);
    assert.equal(normalizePolicyPath(""), null);
    assert.equal(normalizePolicyPath("   "), null);
    assert.equal(normalizePolicyPath(null), null);
    assert.equal(normalizePolicyPath(42), null);
  });
});

describe("isPathInsideRoot / isPathInsideAnyRoot", () => {
  it("根自身与子路径算在内，同前缀兄弟目录不算", () => {
    assert.equal(isPathInsideRoot(WORKSPACE, WORKSPACE), true);
    assert.equal(isPathInsideRoot(`${WORKSPACE}/a/b.txt`, WORKSPACE), true);
    assert.equal(isPathInsideRoot("/Users/tester/Documents/ws-ab", WORKSPACE), false);
    assert.equal(isPathInsideRoot("/Users/tester/Documents", WORKSPACE), false);
  });
  it("Windows 语义下大小写不敏感、分隔符统一", () => {
    assert.equal(isPathInsideRoot("C:\\Work\\WS\\A\\x.txt", "c:/work/ws", "win32"), true);
  });
  it("多根判定忽略非法项，不因空数组误放行", () => {
    assert.equal(isPathInsideAnyRoot(`${WORKSPACE}/x`, [null, "", { path: "" }, WORKSPACE]), true);
    assert.equal(isPathInsideAnyRoot("/etc/passwd", [WORKSPACE]), false);
    assert.equal(isPathInsideAnyRoot("/etc/passwd", []), false);
  });
});

describe("sensitivePathReason", () => {
  const context = { dataRoots: [DATA_ROOT], platform: "darwin" };
  it("凭据目录 / shell 启动文件 / 自启动目录一律敏感", () => {
    assert.equal(sensitivePathReason(`${HOME}/.ssh/id_rsa`, context), "sensitive_ssh");
    assert.equal(sensitivePathReason(`${HOME}/.zshrc`, context), "sensitive_shell_profile");
    assert.equal(sensitivePathReason(`${HOME}/Library/LaunchAgents/x.plist`, context), "sensitive_autostart");
    assert.equal(sensitivePathReason("/Users/tester/documents/WS-A/cmd", context), null);
  });
  it("可执行 / 脚本后缀敏感（系统默认处理器可能直接执行）", () => {
    assert.equal(sensitivePathReason(`${HOME}/Downloads/evil.command`, context), "sensitive_executable");
    assert.equal(sensitivePathReason(`${HOME}/Downloads/evil.exe`, context), "sensitive_executable");
    assert.equal(sensitivePathReason(`${HOME}/Downloads/report.pdf`, context), null);
  });
  it("数据目录内的凭据文件敏感，普通文件不敏感", () => {
    assert.equal(sensitivePathReason(`${DATA_ROOT}/session.json`, context), "sensitive_credential");
    assert.equal(sensitivePathReason(`${DATA_ROOT}/config/.env.local`, context), "sensitive_credential");
    assert.equal(sensitivePathReason(`${DATA_ROOT}/logs/main.log`, context), null);
  });
  it("相对路径按非法处理", () => {
    assert.equal(sensitivePathReason("relative/x", context), "path_not_absolute");
  });
});

describe("createOneShotPathGrants", () => {
  it("登记后可消费一次，第二次失败", () => {
    const grants = createOneShotPathGrants();
    assert.equal(grants.grant("/Users/tester/out/a.txt"), "/Users/tester/out/a.txt");
    assert.equal(grants.consume("/Users/tester/out/a.txt"), true);
    assert.equal(grants.consume("/Users/tester/out/a.txt"), false);
    assert.equal(grants.size(), 0);
  });
  it("过期凭据不可消费；非法路径不登记", () => {
    let now = 1_000;
    const grants = createOneShotPathGrants({ ttlMs: 100, now: () => now });
    grants.grant("/Users/tester/out/a.txt");
    assert.equal(grants.grant("relative.txt"), null);
    now += 101;
    assert.equal(grants.consume("/Users/tester/out/a.txt"), false);
  });
});

describe("createPathAccessBroker", () => {
  function setup({ roots = [WORKSPACE], confirmResult = true } = {}) {
    const confirmations = [];
    const denials = [];
    const broker = createPathAccessBroker({
      getWorkspaceRoots: async () => roots,
      confirm: async (request) => {
        confirmations.push(request);
        return confirmResult;
      },
      getSensitiveContext: () => ({ dataRoots: [DATA_ROOT], platform: "darwin" }),
      log: (level, message) => denials.push({ level, message }),
    });
    return { broker, confirmations, denials };
  }

  it("工作区内路径直接放行，不弹确认", async () => {
    const { broker, confirmations } = setup();
    const result = await broker.authorize({ action: DESKTOP_PATH_ACTION.OPEN_PATH, targetPath: `${WORKSPACE}/a.txt` });
    assert.equal(result.ok, true);
    assert.equal(confirmations.length, 0);
  });

  it("工作区外路径需要确认；允许后同动作同路径本会话不再询问", async () => {
    const { broker, confirmations } = setup();
    const target = "/Users/tester/Downloads/report.pdf";
    const first = await broker.authorize({ action: DESKTOP_PATH_ACTION.OPEN_PATH, targetPath: target });
    assert.equal(first.ok, true);
    assert.equal(first.confirmed, true);
    const second = await broker.authorize({ action: DESKTOP_PATH_ACTION.OPEN_PATH, targetPath: target });
    assert.equal(second.ok, true);
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].label, "用系统程序打开");
  });

  it("用户拒绝后返回 user_denied，且不移入已确认集合", async () => {
    const { broker, confirmations } = setup({ confirmResult: false });
    const target = "/Users/tester/Downloads/report.pdf";
    const result = await broker.authorize({ action: DESKTOP_PATH_ACTION.OPEN_PATH, targetPath: target });
    assert.deepEqual(result, { ok: false, reason: "user_denied" });
    assert.equal(confirmations.length, 1);
  });

  it("系统对话框选过的路径直接放行，不弹确认", async () => {
    const { broker, confirmations } = setup();
    broker.rememberUserSelectedPaths(["/Users/tester/Downloads/report.pdf"]);
    const result = await broker.authorize({
      action: DESKTOP_PATH_ACTION.REVEAL_ITEM,
      targetPath: "/Users/tester/Downloads/report.pdf",
    });
    assert.equal(result.ok, true);
    assert.equal(confirmations.length, 0);
  });

  it("高敏目标在确认之前硬拒绝（工作区内也拒绝）", async () => {
    const { broker, confirmations, denials } = setup();
    const result = await broker.authorize({ action: DESKTOP_PATH_ACTION.TRASH, targetPath: `${WORKSPACE}/.zshrc` });
    assert.deepEqual(result, { ok: false, reason: "sensitive_shell_profile" });
    assert.equal(confirmations.length, 0);
    assert.equal(denials.length, 1);
    assert.match(denials[0].message, /\[security\]/);
  });

  it("相对路径与非法输入 fail-closed", async () => {
    const { broker, confirmations } = setup();
    const result = await broker.authorize({ action: DESKTOP_PATH_ACTION.OPEN_PATH, targetPath: "relative.txt" });
    assert.deepEqual(result, { ok: false, reason: "path_not_absolute" });
    assert.equal(confirmations.length, 0);
  });
});

describe("createFetchOriginPolicy", () => {
  const ALLOWED = ["https://gw.example.com", "https://portal.example.com"];

  it("loopback 任意端口放行；登记 origin 放行；未登记 origin 拒绝", async () => {
    const policy = createFetchOriginPolicy({ getAllowedOrigins: async () => ALLOWED });
    assert.equal((await policy.check("http://127.0.0.1:52123/x")).ok, true);
    assert.equal((await policy.check("http://localhost:8787/x")).ok, true);
    assert.equal((await policy.check("https://gw.example.com/asset/x")).ok, true);
    assert.equal((await policy.check("https://portal.example.com/x")).ok, true);
    const denied = await policy.check("https://evil.example/collect");
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "origin_not_allowed");
    assert.equal(denied.origin, "https://evil.example");
  });

  it("非 http(s) / 带凭据 / 非法 URL / 空串一律拒绝", async () => {
    const policy = createFetchOriginPolicy({ getAllowedOrigins: async () => ALLOWED });
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https://user:pw@gw.example.com/x", "not a url", ""]) {
      assert.equal((await policy.check(url)).ok, false, url);
    }
  });

  it("登记表读取失败时 fail-closed（不因异常放宽）", async () => {
    const policy = createFetchOriginPolicy({
      getAllowedOrigins: async () => {
        throw new Error("boom");
      },
    });
    assert.equal((await policy.check("https://gw.example.com/x")).ok, false);
    // loopback 不依赖登记表，仍然可用（本机服务是既有必需链路）。
    assert.equal((await policy.check("http://127.0.0.1:1/x")).ok, true);
  });

  it("origin 解析与 loopback 判定单测", () => {
    assert.equal(normalizeHttpOrigin("https://GW.example.com/a/b?c=1"), "https://gw.example.com");
    assert.equal(normalizeHttpOrigin("ftp://x"), null);
    assert.equal(isLoopbackOrigin("http://[::1]:9"), true);
    assert.equal(isLoopbackOrigin("https://gw.example.com"), false);
    assert.equal(comparablePathKey("/a/b/"), "/a/b");
  });
});
