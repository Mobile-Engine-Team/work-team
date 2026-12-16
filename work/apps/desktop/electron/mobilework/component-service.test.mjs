// 组件服务：状态面（本地/云端版本、能否下发）、并发去重、进度与失败记录。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { componentEntryPath } from "./component-download.mjs";
import { COMPONENT_VERSION_FILE } from "./component-version.mjs";
import { createLibreofficeComponentService, isComponentUsable } from "./component-service.mjs";

async function withTempRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "mw-component-service-"));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 造一份已安装的组件树（可选版本文件）。 */
async function installFakeComponent(root, version) {
  await mkdir(join(root, "libreoffice", "program"), { recursive: true });
  await writeFile(componentEntryPath(root, "win32"), "bin", "utf8");
  if (version) await writeFile(join(root, "libreoffice", COMPONENT_VERSION_FILE), `${version}\n`, "utf8");
}

function addressResolver({ objectKey = "u-1001/sess-x/file-1", version = "" } = {}) {
  return async () => ({
    objectKey,
    source: "plugin",
    fileName: "libreoffice.7z",
    sha256: "",
    version,
    objectKeyKey: "MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64",
    sha256Key: null,
    versionKey: null,
    configSource: "env",
  });
}

test("未安装 + 配了地址 → 可下发（canProvision）", async () => {
  await withTempRoot(async (root) => {
    const service = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: addressResolver({ version: "25.2.1.2" }),
      platform: "win32",
    });
    const status = await service.getLibreofficeStatus();
    assert.equal(status.installed, false);
    assert.equal(status.needsUpdate, false);
    assert.equal(status.cloudVersion, "25.2.1.2");
    assert.equal(status.addressConfigured, true);
    assert.equal(status.canProvision, true);
    assert.equal(status.provisioning, false);
    assert.equal(isComponentUsable(status), false);
  });
});

test("已安装且版本落后 → needsUpdate=true；版本未知 → 不催更新", async () => {
  await withTempRoot(async (root) => {
    await installFakeComponent(root, "24.8.4.2");
    const stale = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: addressResolver({ version: "25.2.1.2" }),
      platform: "win32",
    });
    const staleStatus = await stale.getLibreofficeStatus();
    assert.equal(staleStatus.installed, true);
    assert.equal(staleStatus.localVersion, "24.8.4.2");
    assert.equal(staleStatus.needsUpdate, true);
    assert.equal(isComponentUsable(staleStatus), false);

    const unknownRoot = await mkdtemp(join(tmpdir(), "mw-component-service-unknown-"));
    try {
      await installFakeComponent(unknownRoot, null);
      const unknown = createLibreofficeComponentService({
        getComponentsRoot: () => unknownRoot,
        resolveAddress: addressResolver({ version: "25.2.1.2" }),
        platform: "win32",
      });
      const unknownStatus = await unknown.getLibreofficeStatus();
      assert.equal(unknownStatus.localVersion, null);
      assert.equal(unknownStatus.needsUpdate, false);
      assert.equal(isComponentUsable(unknownStatus), true);
    } finally {
      await rm(unknownRoot, { recursive: true, force: true });
    }
  });
});

test("对象路径未配置 → canProvision=false，provision 返回 skipped 且不是失败", async () => {
  await withTempRoot(async (root) => {
    const service = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: addressResolver({ objectKey: "" }),
      platform: "win32",
    });
    const status = await service.getLibreofficeStatus();
    assert.equal(status.addressConfigured, false);
    assert.equal(status.canProvision, false);

    const result = await service.provisionLibreoffice();
    assert.equal(result.status, "skipped");
    assert.match(result.reason, /未配置组件对象路径/);

    const after = await service.getLibreofficeStatus();
    assert.equal(after.lastFailure, null);
  });
});

test("并发去重：两次点击只下发一次，进度事件原样转发，终态后 provisioning 归位", async () => {
  await withTempRoot(async (root) => {
    const progressSeen = [];
    let provisionCalls = 0;
    /** @type {((value?: unknown) => void) | null} */
    let release = null;
    const gate = new Promise((resolve) => { release = resolve; });

    const service = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: addressResolver({ version: "25.2.1.2" }),
      platform: "win32",
      onProgress: (event) => progressSeen.push(event),
      refreshOfficeConverter: async () => ({ updated: true, bin: "soffice", source: "component" }),
      provision: async ({ onProgress }) => {
        provisionCalls += 1;
        onProgress({ phase: "downloading", percent: 30, mode: "install" });
        await gate;
        await installFakeComponent(root, "25.2.1.2");
        onProgress({ phase: "done", percent: 100, mode: "install" });
        return { status: "installed", mode: "install", version: "25.2.1.2" };
      },
    });

    const first = service.provisionLibreoffice();
    const second = service.provisionLibreoffice();
    await Promise.resolve();

    // 在途期间状态面要能看到"正在下发 + 当前进度"，渲染层切页回来据此恢复。
    const during = await service.getLibreofficeStatus();
    assert.equal(during.provisioning, true);
    assert.deepEqual(during.progress, { phase: "downloading", percent: 30, mode: "install", at: during.progress.at });
    assert.equal(typeof during.progress.at, "number");

    release?.();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(provisionCalls, 1);
    assert.equal(firstResult.status, "installed");
    assert.equal(secondResult, firstResult);
    assert.deepEqual(progressSeen.map((event) => event.phase), ["downloading", "done"]);

    const after = await service.getLibreofficeStatus();
    assert.equal(after.provisioning, false);
    assert.equal(after.progress, null);
    assert.equal(after.installed, true);
    assert.equal(after.lastFailure, null);
    assert.equal(isComponentUsable(after), true);
  });
});

test("失败记入 lastFailure 并可重试；clearFailure 清空", async () => {
  await withTempRoot(async (root) => {
    let attempt = 0;
    const service = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: addressResolver({ version: "25.2.1.2" }),
      platform: "win32",
      now: () => 1700000000000,
      provision: async ({ onProgress }) => {
        attempt += 1;
        onProgress({ phase: "downloading", percent: 60, mode: "update" });
        if (attempt === 1) return { status: "failed", mode: "update", reason: "HTTP 503" };
        await installFakeComponent(root, "25.2.1.2");
        return { status: "installed", mode: "update", version: "25.2.1.2" };
      },
    });

    const failed = await service.provisionLibreoffice();
    assert.equal(failed.status, "failed");
    const afterFailure = await service.getLibreofficeStatus();
    assert.deepEqual(afterFailure.lastFailure, { reason: "HTTP 503", mode: "update", at: 1700000000000 });

    const retried = await service.provisionLibreoffice();
    assert.equal(retried.status, "installed");
    const afterRetry = await service.getLibreofficeStatus();
    assert.equal(afterRetry.lastFailure, null);
  });
});

test("解析地址抛错 → status.resolveError 有值且 canProvision=false", async () => {
  await withTempRoot(async (root) => {
    const service = createLibreofficeComponentService({
      getComponentsRoot: () => root,
      resolveAddress: async () => { throw new Error("接口不可达"); },
      platform: "win32",
    });
    const status = await service.getLibreofficeStatus();
    assert.equal(status.addressConfigured, false);
    assert.equal(status.canProvision, false);
    assert.match(status.resolveError, /接口不可达/);
  });
});
