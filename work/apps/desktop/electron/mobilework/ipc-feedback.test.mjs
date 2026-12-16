// IPC coverage for `feedback:open`: kf token stays in main, origin from CMCC_BASE.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";

import { registerMobileWorkIpc } from "./ipc.mjs";
import * as oidc from "./oidc.mjs";
import { _resetConfigDir, _setConfigDir, saveOidcSession } from "./store.mjs";
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from "./secret-vault.mjs";

const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

const ENV_KEYS = ["CMCC_BASE", "OIDC_BASE_URL", "OIDC_CLIENT_ID", "MOBILEWORK_CLOUD_WEB_ORIGIN"];

const MOCK_ACCOUNT = {
  id: "ea0a0c57c65d",
  username: "feedback",
  displayName: "Feedback User",
  role: "user",
  authType: "oidc",
};

function makeJsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureInvoke(options = {}) {
  const state = {};
  registerMobileWorkIpc(
    {
      handle(_channel, handler) {
        state.invoke = handler;
      },
    },
    options,
  );
  if (typeof state.invoke !== "function") throw new Error("IPC handler was not registered");
  return state.invoke;
}

let savedEnv = {};
let savedFetch = null;
let tempDir = "";

beforeEach(async () => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  savedFetch = globalThis.fetch;
  // 显式关掉范围 origin，避免 readRuntimeEnv 回落到构建机上的 .env.uat；
  // 需要验证 4.4 域名行为的用例会自行覆盖该键。
  process.env.MOBILEWORK_CLOUD_WEB_ORIGIN = "";
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-ipc-feedback-"));
  _setConfigDir(tempDir);
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
});

afterEach(async () => {
  oidc.stopTokenValidationTimer();
  globalThis.fetch = savedFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  _resetConfigDir();
  _resetVaultKeyAdapter();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe("feedback:open", () => {
  it("fails closed when the desktop shell cannot open URLs", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    const invoke = captureInvoke({
      shell: {
        async openPath() {
          return "";
        },
      },
    });
    const result = await invoke(null, "feedback:open", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /桌面外链能力尚未就绪/);
  });

  it("fails closed when the portal origin is not configured", async () => {
    process.env.CMCC_BASE = "";
    process.env.OIDC_BASE_URL = "";
    const invoke = captureInvoke({
      shell: {
        async openPath() {
          return "";
        },
        async openExternal() {},
      },
    });
    const result = await invoke(null, "feedback:open", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /门户地址未配置/);
  });

  it("fails closed when there is no OIDC session", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    const invoke = captureInvoke({
      shell: {
        async openPath() {
          return "";
        },
        async openExternal() {},
      },
    });
    const result = await invoke(null, "feedback:open", {});
    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.match(result.error.diagnosticMessage, /未登录或登录已过期/);
  });

  it("opens the CMCC_BASE feedback URL with the kf token from /gm/user/kf/info", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "feedback-user", username: "feedback", displayName: "Feedback User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith("/gm/client/ping")) {
        return makeJsonResponse({ code: 200 });
      }
      if (target.endsWith("/gm/user/kf/info")) {
        return makeJsonResponse({
          code: 200,
          message: "操作成功",
          data: "kf-from-api",
        });
      }
      return makeJsonResponse({}, 404);
    };

    let opened = "";
    const invoke = captureInvoke({
      shell: {
        async openPath() {
          return "";
        },
        async openExternal(url) {
          opened = url;
        },
      },
    });

    const result = await invoke(null, "feedback:open", {});
    assert.equal(result.ok, true);
    assert.equal(
      opened,
      "http://gw.example.com:9070/pjcustomer/pjcust/order/billoflading.html?token=kf-from-api&system=mw&platformCode=mw",
    );
  });

  it("opens the 4.4 范围内域名 + HTTPS feedback URL when the scoped origin is configured", async () => {
    process.env.CMCC_BASE = "http://gw.example.com:9070";
    process.env.MOBILEWORK_CLOUD_WEB_ORIGIN = "https://mobilework.example.test:9070";
    process.env.OIDC_BASE_URL = "http://test-idp.example.com/rbacmgr/api";
    process.env.OIDC_CLIENT_ID = "test-client";

    await saveOidcSession(MOCK_ACCOUNT, {
      type: "oidc",
      accessToken: "at-live",
      refreshToken: "rt-live",
      idToken: "id-live",
      accessTokenExpiresAt: Date.now() + 3600_000,
      claims: { sub: "feedback-user", username: "feedback", displayName: "Feedback User" },
      updatedAt: Date.now(),
    });

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith("/gm/user/mw/info")) {
        return makeJsonResponse({ code: 200, data: { id: 1, realName: "Feedback User" } });
      }
      if (target.endsWith("/gm/user/kf/info")) {
        return makeJsonResponse({ code: 200, message: "操作成功", data: "kf-from-api" });
      }
      return makeJsonResponse({}, 404);
    };

    let opened = "";
    const invoke = captureInvoke({
      shell: {
        async openPath() {
          return "";
        },
        async openExternal(url) {
          opened = url;
        },
      },
    });

    const result = await invoke(null, "feedback:open", {});
    assert.equal(result.ok, true);
    assert.equal(
      opened,
      "https://mobilework.example.test:9070/pjcustomer/pjcust/order/billoflading.html?token=kf-from-api&system=mw&platformCode=mw",
    );
  });
});
