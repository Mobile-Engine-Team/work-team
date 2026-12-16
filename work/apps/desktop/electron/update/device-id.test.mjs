// device-id.mjs：deviceId 持久化与设备指纹派生的纯函数测试（路径/依赖注入，无 electron）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { deriveFingerprintIdentity, getOrCreateDeviceId } from "./device-id.mjs";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UOS_HWID = "007FED7FED7FED7FED7FED7FED5B986A9C7FF0D733D9982390F818F0E30F63C5709C255EE955C0B1C7A2920668D1B4289F8200543F9A306B54C5C0C59D09";
const noUos = async () => {
  throw new Error("busctl unavailable");
};

function uosBusctlOutput(hwid) {
  return JSON.stringify({ type: "a{sv}", data: { HWID: { type: "s", data: hwid }, OSID: { type: "s", data: "OSID-X" } } });
}

describe("getOrCreateDeviceId", () => {
  it("文件不存在且指纹可用时持久化派生值（version 2 + 来源）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    const deviceId = await getOrCreateDeviceId(filePath, {
      fingerprint: async () => ({ deviceId: "fp-derived-id", source: "hostname" }),
    });

    assert.equal(deviceId, "fp-derived-id");
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(persisted, { version: 2, deviceId: "fp-derived-id", source: "hostname" });
    await rm(dir, { recursive: true, force: true });
  });

  it("指纹不可用时回落随机 UUID v4 并持久化（source=random）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    const deviceId = await getOrCreateDeviceId(filePath, {
      fingerprint: async () => null,
    });

    assert.match(deviceId, UUID_V4_RE);
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(persisted.version, 2);
    assert.equal(persisted.deviceId, deviceId);
    assert.equal(persisted.source, "random");
    await rm(dir, { recursive: true, force: true });
  });

  it("v2 记录原样复用，不走指纹（存量设备身份不变）", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    await writeFile(filePath, `${JSON.stringify({ version: 2, deviceId: "DEV-EXISTING", source: "uos-hwid" }, null, 2)}\n`, "utf8");

    const deviceId = await getOrCreateDeviceId(filePath, {
      fingerprint: async () => ({ deviceId: "fp-derived-id", source: "hostname" }),
    });
    assert.equal(deviceId, "DEV-EXISTING");
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(persisted.deviceId, "DEV-EXISTING");
    await rm(dir, { recursive: true, force: true });
  });

  it("v1 旧记录强制按新指纹重算并改写为 v2，触发 onRecompute", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    await writeFile(filePath, `${JSON.stringify({ deviceId: "DEV-CLONED" }, null, 2)}\n`, "utf8");

    const recomputes = [];
    const deviceId = await getOrCreateDeviceId(filePath, {
      onRecompute: (message) => recomputes.push(message),
      fingerprint: async () => ({ deviceId: "fp-new-id", source: "hostname" }),
    });

    assert.equal(deviceId, "fp-new-id");
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.deepEqual(persisted, { version: 2, deviceId: "fp-new-id", source: "hostname" });
    assert.equal(recomputes.length, 1);
    await rm(dir, { recursive: true, force: true });
  });

  it("文件损坏时走指纹重建并触发 onCorrupt 告警", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    await writeFile(filePath, "{ not valid json", "utf8");

    const corrupts = [];
    const deviceId = await getOrCreateDeviceId(filePath, {
      onCorrupt: (m) => corrupts.push(m),
      fingerprint: async () => ({ deviceId: "fp-recovered-id", source: "hostname" }),
    });

    assert.equal(deviceId, "fp-recovered-id");
    assert.equal(corrupts.length, 1);
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(persisted.version, 2);
    assert.equal(persisted.deviceId, "fp-recovered-id");
    await rm(dir, { recursive: true, force: true });
  });

  it("deviceId 为空时重建并告警", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mw-device-id-"));
    const filePath = path.join(dir, "device-id.json");
    await writeFile(filePath, `${JSON.stringify({ deviceId: "" }, null, 2)}\n`, "utf8");

    const corrupts = [];
    const deviceId = await getOrCreateDeviceId(filePath, {
      onCorrupt: (m) => corrupts.push(m),
      fingerprint: async () => null,
    });
    assert.match(deviceId, UUID_V4_RE);
    assert.equal(corrupts.length, 1);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("deriveFingerprintIdentity", () => {
  it("linux UOS：优先使用 D-Bus 的 HWID，同输入派生同一 UUID v4 格式值", async () => {
    const execFileImpl = async (cmd, args) => {
      assert.equal(cmd, "busctl");
      assert.deepEqual(args, [
        "--system",
        "--json=short",
        "get-property",
        "com.deepin.license",
        "/com/deepin/license/Info",
        "com.deepin.license.Info",
        "HardwareInfo",
      ]);
      return { stdout: uosBusctlOutput(UOS_HWID) };
    };
    const a = await deriveFingerprintIdentity({ platform: "linux", execFileImpl });
    const b = await deriveFingerprintIdentity({ platform: "linux", execFileImpl });
    assert.equal(a.source, "uos-hwid");
    assert.match(a.deviceId, UUID_V4_RE);
    assert.equal(a.deviceId, b.deviceId);
  });

  it("linux：HWID 不可用时回落主机名", async () => {
    const identity = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      hostnameImpl: () => "desktop-2f9e1dfa491c4a13\n",
    });
    assert.equal(identity.source, "hostname");
    assert.match(identity.deviceId, UUID_V4_RE);
  });

  it("linux：HWID 输出非法 JSON 时回落主机名", async () => {
    const identity = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: async () => ({ stdout: "{ not json" }),
      hostnameImpl: () => "desktop-a",
    });
    assert.equal(identity.source, "hostname");
  });

  it("linux：主机名为 localhost 时回落 machine-id", async () => {
    const readFileImpl = async (p) => {
      if (p === "/etc/machine-id") return "fb9b971c4f0f40a48d610efa77f8cdf3\n";
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    };
    const identity = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      readFileImpl,
      hostnameImpl: () => "localhost",
    });
    assert.equal(identity.source, "machine-id");
    assert.match(identity.deviceId, UUID_V4_RE);
  });

  it("linux：/etc/machine-id 缺失时回落 /var/lib/dbus/machine-id", async () => {
    const readFileImpl = async (p) => {
      if (p === "/var/lib/dbus/machine-id") return "dbus-machine-id\n";
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    };
    const identity = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      readFileImpl,
      hostnameImpl: () => "",
    });
    assert.equal(identity.source, "machine-id");
    assert.match(identity.deviceId, UUID_V4_RE);
  });

  it("linux：全部来源不可用时返回 null", async () => {
    const identity = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      readFileImpl: async () => {
        throw new Error("EACCES");
      },
      hostnameImpl: () => "",
    });
    assert.equal(identity, null);
  });

  it("darwin：回落到 ioreg 的 IOPlatformUUID", async () => {
    const execFileImpl = async (cmd, args) => {
      assert.equal(cmd, "ioreg");
      assert.deepEqual(args, ["-rd1", "-c", "IOPlatformExpertDevice"]);
      return { stdout: '"IOPlatformUUID" = "ABCD-1234-EFGH-5678"\n' };
    };
    const identity = await deriveFingerprintIdentity({ platform: "darwin", execFileImpl, hostnameImpl: () => "" });
    assert.equal(identity.source, "machine-id");
    assert.match(identity.deviceId, UUID_V4_RE);
  });

  it("win32：回落到注册表 MachineGuid", async () => {
    const execFileImpl = async (cmd) => {
      assert.equal(cmd, "reg");
      return { stdout: "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    {12345-ABCDE}\r\n" };
    };
    const identity = await deriveFingerprintIdentity({ platform: "win32", execFileImpl, hostnameImpl: () => "" });
    assert.equal(identity.source, "machine-id");
    assert.match(identity.deviceId, UUID_V4_RE);
  });

  it("来源值大小写差异不影响派生结果", async () => {
    const lower = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      hostnameImpl: () => "desktop-a",
    });
    const upper = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      hostnameImpl: () => "Desktop-A",
    });
    assert.deepEqual(lower, upper);

    const machineIdLower = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      readFileImpl: async () => "abcd\n",
      hostnameImpl: () => "",
    });
    const machineIdUpper = await deriveFingerprintIdentity({
      platform: "linux",
      execFileImpl: noUos,
      readFileImpl: async () => "ABCD\n",
      hostnameImpl: () => "",
    });
    assert.deepEqual(machineIdLower, machineIdUpper);
  });

  it("不支持的平台在所有来源缺失时返回 null", async () => {
    assert.equal(await deriveFingerprintIdentity({ platform: "freebsd", hostnameImpl: () => "" }), null);
  });

  it("子进程失败（超时/不存在）只降级不抛错", async () => {
    const execFileImpl = async () => {
      throw new Error("timed out");
    };
    assert.equal(await deriveFingerprintIdentity({ platform: "darwin", execFileImpl, hostnameImpl: () => "" }), null);
  });
});
