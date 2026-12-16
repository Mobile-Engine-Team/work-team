import assert from "node:assert/strict";
import test from "node:test";

import { installMediaPermissionHandlers } from "./media-permissions.mjs";

function createStubSession() {
  const handlers = {};
  return {
    handlers,
    defaultSession: {
      setPermissionRequestHandler: (fn) => {
        handlers.request = fn;
      },
      setPermissionCheckHandler: (fn) => {
        handlers.check = fn;
      },
    },
  };
}

/**
 * 结构桩：窗口销毁后读 webContents getter 抛 "Object has been destroyed"，
 * 与真实 BrowserWindow 的销毁语义一致。
 */
function createStubMainWindow({ webContentsId = 7, destroyed = false } = {}) {
  let isDestroyed = destroyed;
  const webContents = { id: webContentsId, isDestroyed: () => isDestroyed };
  return {
    get webContents() {
      if (isDestroyed) throw new TypeError("Object has been destroyed");
      return webContents;
    },
    isDestroyed: () => isDestroyed,
  };
}

function createHarness({ destroyed = false } = {}) {
  const win = createStubMainWindow({ destroyed });
  const session = createStubSession();
  installMediaPermissionHandlers(session, () => win);
  return session.handlers;
}

test("回归：主窗口销毁后权限回调不再抛 Object has been destroyed，一律拒绝", () => {
  const handlers = createHarness({ destroyed: true });
  const decisions = [];
  assert.doesNotThrow(() =>
    handlers.request(
      { id: 7 },
      "notifications",
      (decision) => decisions.push(decision),
      { requestingUrl: "file://" },
    ),
  );
  assert.deepEqual(decisions, [false]);
  assert.equal(handlers.check({ id: 7 }, "notifications", "file://", {}), false);
});

test("存活窗口：主窗口 webContents 的非媒体权限放行，非主窗口与非本地来源拒绝", () => {
  const handlers = createHarness();
  const decisions = [];
  handlers.request({ id: 7 }, "geolocation", (d) => decisions.push(d), { requestingUrl: "file://" });
  handlers.request({ id: 99 }, "geolocation", (d) => decisions.push(d), { requestingUrl: "file://" });
  handlers.request({ id: 7 }, "geolocation", (d) => decisions.push(d), { requestingUrl: "https://example.com/" });
  handlers.request({ id: 7 }, "geolocation", (d) => decisions.push(d), { requestingUrl: "mobilework-shell://app/index.html" });
  assert.deepEqual(decisions, [true, false, false, true]);
});

test("存活窗口：媒体权限只放行主窗口的纯音频请求", () => {
  const handlers = createHarness();
  const decisions = [];
  handlers.request({ id: 7 }, "media", (d) => decisions.push(d), { requestingUrl: "file://", mediaType: "audio" });
  handlers.request({ id: 7 }, "media", (d) => decisions.push(d), { requestingUrl: "file://", mediaType: "video" });
  handlers.request({ id: 7 }, "media", (d) => decisions.push(d), { requestingUrl: "file://", mediaTypes: ["audio", "video"] });
  handlers.request({ id: 7 }, "media", (d) => decisions.push(d), { requestingUrl: "file://", mediaTypes: ["audio"] });
  assert.deepEqual(decisions, [true, false, false, true]);
});
