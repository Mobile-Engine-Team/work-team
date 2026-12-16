import assert from "node:assert/strict";
import test from "node:test";

import {
  isForbiddenRawCdpSwitch,
  resolveUnsafeRawCdpPort,
} from "./raw-cdp-policy.mjs";

test("raw CDP stays disabled in packaged builds unless explicitly baked", () => {
  // 开发路径的三个开关在打包版里一律无效 —— 打包版只认构建期 baked 的许可。
  assert.equal(resolveUnsafeRawCdpPort({
    isPackaged: true,
    isDevMode: true,
    unsafeRemoteDebugEnabled: true,
    portValue: "9823",
  }), 0);

  // 常规发布包(未 baked / 显式 false)必须关闭。
  for (const packagedCdpAllowed of [undefined, false]) {
    assert.equal(resolveUnsafeRawCdpPort({
      isPackaged: true,
      isDevMode: false,
      unsafeRemoteDebugEnabled: false,
      portValue: "9823",
      packagedCdpAllowed,
    }), 0);
  }
});

test("packaged diagnostics build opens raw CDP only with a baked allow AND a valid port", () => {
  // CI 参数 enable_cdp=true baked 进 build-info.json 的特制诊断包。
  assert.equal(resolveUnsafeRawCdpPort({
    isPackaged: true,
    packagedCdpAllowed: true,
    portValue: "9823",
  }), 9823);

  // baked 允许也不能省掉合法端口 —— 不会因为 baked 就自动监听。
  for (const portValue of ["", "0", "65536", "9823junk"]) {
    assert.equal(resolveUnsafeRawCdpPort({
      isPackaged: true,
      packagedCdpAllowed: true,
      portValue,
    }), 0);
  }
});

test("raw CDP requires every explicit development opt-in", () => {
  assert.equal(resolveUnsafeRawCdpPort({
    isPackaged: false,
    isDevMode: true,
    unsafeRemoteDebugEnabled: true,
    portValue: "9823",
  }), 9823);

  for (const options of [
    { isPackaged: false, isDevMode: false, unsafeRemoteDebugEnabled: true, portValue: "9823" },
    { isPackaged: false, isDevMode: true, unsafeRemoteDebugEnabled: false, portValue: "9823" },
    { isPackaged: false, isDevMode: true, unsafeRemoteDebugEnabled: true, portValue: "" },
    { isPackaged: false, isDevMode: true, unsafeRemoteDebugEnabled: true, portValue: "0" },
    { isPackaged: false, isDevMode: true, unsafeRemoteDebugEnabled: true, portValue: "65536" },
    { isPackaged: false, isDevMode: true, unsafeRemoteDebugEnabled: true, portValue: "9823junk" },
  ]) {
    assert.equal(resolveUnsafeRawCdpPort(options), 0);
  }
});

test("recognizes every process-level remote debugging switch", () => {
  for (const name of [
    "remote-debugging-port",
    "remote-debugging-address",
    "remote-debugging-pipe",
    "remote-debugging-socket-fd",
    "remote-allow-origins",
    "REMOTE-DEBUGGING-PORT",
  ]) {
    assert.equal(isForbiddenRawCdpSwitch(name), true, name);
  }
  assert.equal(isForbiddenRawCdpSwitch("disable-gpu"), false);
});
