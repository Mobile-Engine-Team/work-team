// ── Device id persistence ────────────────────────────────────────────────
// check-update / download/report 使用 deviceId 标识本机。解析优先级：
//   1. 已持久化的 deviceId（原子写，临时文件 + fsync + rename，与
//      transaction.mjs 同款，当前 version:2）→ 原样复用，保证身份稳定；
//   2. 旧版记录（无 version 或 version 非当前值）→ 按新指纹强制重算并改写
//      （2026-10-07：同母镜像克隆的云电脑机器标识相同，旧派生的 deviceId
//      全机一致，只有改按实例唯一的源重算才能区分）；
//   3. 文件缺失 / 损坏 → 按指纹派生（删掉整个 persistent 目录也能复原
//      同一个值）；
//   4. 指纹取不到（精简系统 / 权限异常 / 容器）→ 随机 UUID v4 兜底。
//
// 指纹源优先级（全部 best-effort，任何一步失败只降级，不抛错阻塞调用方）：
//   1. linux UOS：系统 D-Bus com.deepin.license 的 HardwareInfo.HWID
//      （即 uos-activator-cmd -q 的「设备标识」，普通用户可读，激活体系按
//      实例生成）；
//   2. 主机名：云桌面平台按实例生成（如 desktop-<hash>-<时间戳>），重启不变；
//      排除 localhost 一类通用名；
//   3. 平台机器标识：linux /etc/machine-id（回落 /var/lib/dbus/machine-id）、
//      darwin ioreg IOPlatformUUID、win32 注册表 MachineGuid。
// 派生为 sha256(盐+平台+来源+值) 截成 UUID v4 格式，与 randomUUID 分支同形。
//
// 路径由调用方注入（main.mjs 用 persistent 数据根下的 config/device-id.json），
// 本模块不 import electron、不自行 os.homedir()。

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// 哈希盐：固定串即可，目的是避免与其他用途的机器标识哈希撞库，非机密。
const FINGERPRINT_SALT = "mobilework-device-id-v1";
const FINGERPRINT_EXEC_TIMEOUT_MS = 5000;
// device-id.json 记录版本：2 = 按实例唯一源（UOS HWID / 主机名）派生。
// 无 version 的旧记录在升级后一律强制重算，消除克隆镜像共享的旧值。
const DEVICE_ID_FILE_VERSION = 2;
// 通用主机名不代表实例身份，不能当指纹源。
const GENERIC_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "localhost6", "localhost6.localdomain"]);
// UOS 激活服务的 D-Bus 坐标（uos-activator-cmd -q 的查询同源）。
const UOS_LICENSE_SERVICE = "com.deepin.license";
const UOS_LICENSE_PATH = "/com/deepin/license/Info";
const UOS_LICENSE_INTERFACE = "com.deepin.license.Info";

const execFileAsync = promisify(execFile);

/** @type {ExecFileLite} */
const defaultExecFile = (cmd, args, options) => execFileAsync(cmd, args, options);

/**
 * 原子写 device-id.json（临时文件 + fsync + rename）。
 * @param {string} filePath
 * @param {{ deviceId: string, source: string }} record
 */
async function writeDeviceIdAtomic(filePath, record) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(
    { version: DEVICE_ID_FILE_VERSION, deviceId: record.deviceId, source: record.source },
    null,
    2,
  )}\n`;
  const handle = await open(tmp, "w");
  try {
    await handle.writeFile(payload, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/**
 * 读取并解析 device-id.json 记录；不存在返回 null；损坏返回 null 并触发 onCorrupt。
 * 无 version 字段的旧记录以 version 0 返回，由调用方按新指纹强制重算。
 * @param {string} filePath
 * @param {{ onCorrupt?: (message: string) => void }} [options]
 * @returns {Promise<{ version: number, deviceId: string, source: string } | null>}
 */
async function readDeviceIdRecord(filePath, { onCorrupt = () => {} } = {}) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    const deviceId = typeof parsed?.deviceId === "string" ? parsed.deviceId.trim() : "";
    if (deviceId) {
      return {
        version: Number.isInteger(parsed?.version) ? parsed.version : 0,
        deviceId,
        source: typeof parsed?.source === "string" ? parsed.source : "",
      };
    }
    onCorrupt(`device-id: empty deviceId in ${filePath}`);
    return null;
  } catch (err) {
    onCorrupt(`device-id: corrupt device-id file ${filePath}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/**
 * sha256 → UUID v4 格式（置版本/变体位，与 randomUUID 分支同形）。
 * @param {string} input
 * @returns {string}
 */
function hashToUuidV4(input) {
  const hex = createHash("sha256").update(input).digest("hex").slice(0, 32);
  const withVersion = `${hex.slice(0, 12)}4${hex.slice(13)}`;
  const variant = ((parseInt(withVersion[16], 16) & 0x3) | 0x8).toString(16);
  const body = `${withVersion.slice(0, 16)}${variant}${withVersion.slice(17)}`;
  return `${body.slice(0, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}-${body.slice(16, 20)}-${body.slice(20)}`;
}

/**
 * @typedef {(path: string, encoding: BufferEncoding) => Promise<string>} ReadTextFile
 * @typedef {(cmd: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>} ExecFileLite
 * @typedef {{ platform: NodeJS.Platform, readFileImpl: ReadTextFile, execFileImpl: ExecFileLite }} MachineIdDeps
 */

/**
 * 读取平台机器标识；取不到返回 null。实现均为 best-effort：
 * 任何读取/解析失败只返回 null，由调用方降级。
 * @param {MachineIdDeps} deps
 * @returns {Promise<string | null>}
 */
async function readMachineId({ platform, readFileImpl, execFileImpl }) {
  try {
    if (platform === "linux") {
      for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        try {
          const id = (await readFileImpl(candidate, "utf8")).trim();
          if (id) return id;
        } catch {
          // 候选路径不存在或不可读 → 试下一个。
        }
      }
      return null;
    }
    if (platform === "darwin") {
      const { stdout } = await execFileImpl("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { timeout: FINGERPRINT_EXEC_TIMEOUT_MS });
      const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout);
      return match ? match[1] : null;
    }
    if (platform === "win32") {
      const { stdout } = await execFileImpl("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], { timeout: FINGERPRINT_EXEC_TIMEOUT_MS });
      const match = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(stdout);
      return match ? match[1] : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 读 UOS 激活服务的 HardwareInfo.HWID（普通用户可读的系统 D-Bus 属性）。
 * uid 不可读、服务不存在、输出非法 JSON 等一律返回 null。
 * 用 busctl --json=short 的结构化输出，避免解析中文 CLI 文案。
 * @param {{ execFileImpl: ExecFileLite }} deps
 * @returns {Promise<string | null>}
 */
async function readUosHardwareId({ execFileImpl }) {
  try {
    const { stdout } = await execFileImpl(
      "busctl",
      [
        "--system",
        "--json=short",
        "get-property",
        UOS_LICENSE_SERVICE,
        UOS_LICENSE_PATH,
        UOS_LICENSE_INTERFACE,
        "HardwareInfo",
      ],
      { timeout: FINGERPRINT_EXEC_TIMEOUT_MS },
    );
    const hwid = JSON.parse(stdout)?.data?.HWID?.data;
    return typeof hwid === "string" && hwid.trim() ? hwid.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 按优先级解析指纹源：UOS HWID → 主机名 → 平台机器标识。
 * @param {{ platform: NodeJS.Platform, readFileImpl: ReadTextFile, execFileImpl: ExecFileLite, hostnameImpl: () => string }} deps
 * @returns {Promise<{ source: "uos-hwid" | "hostname" | "machine-id", value: string } | null>}
 */
async function resolveFingerprintSource({ platform, readFileImpl, execFileImpl, hostnameImpl }) {
  if (platform === "linux") {
    const hwid = await readUosHardwareId({ execFileImpl });
    if (hwid) return { source: "uos-hwid", value: hwid.toLowerCase() };
  }
  try {
    const hostname = String(hostnameImpl() ?? "").trim().toLowerCase();
    if (hostname && !GENERIC_HOSTNAMES.has(hostname)) return { source: "hostname", value: hostname };
  } catch {
    // hostname() 异常只降级。
  }
  const machineId = await readMachineId({ platform, readFileImpl, execFileImpl });
  if (machineId) return { source: "machine-id", value: machineId.toLowerCase() };
  return null;
}

/**
 * 从设备指纹派生确定性身份；所有来源都取不到返回 null。
 * 依赖可注入（测试用），默认走真实系统接口。
 * @param {{ platform?: NodeJS.Platform, readFileImpl?: ReadTextFile, execFileImpl?: ExecFileLite, hostnameImpl?: () => string }} [options]
 * @returns {Promise<{ deviceId: string, source: "uos-hwid" | "hostname" | "machine-id" } | null>}
 */
export async function deriveFingerprintIdentity({
  platform = process.platform,
  readFileImpl = readFile,
  execFileImpl = defaultExecFile,
  hostnameImpl = os.hostname,
} = {}) {
  const fingerprint = await resolveFingerprintSource({ platform, readFileImpl, execFileImpl, hostnameImpl });
  if (!fingerprint) return null;
  return {
    deviceId: hashToUuidV4(`${FINGERPRINT_SALT}${platform}${fingerprint.source}:${fingerprint.value}`),
    source: fingerprint.source,
  };
}

/**
 * 取本机 deviceId：v2 记录原样复用；旧记录/文件缺失/损坏则按指纹派生
 * （UOS HWID → 主机名 → 机器标识）并原子写 v2 记录；指纹不可用时生成
 * 随机 UUID v4 兜底。
 * @param {string} filePath 持久化文件绝对路径
 * @param {{
 *   onCorrupt?: (message: string) => void,
 *   onRecompute?: (message: string) => void,
 *   fingerprint?: () => Promise<{ deviceId: string, source: string } | null>,
 * }} [options]
 *   onRecompute：旧版记录被强制重算时回调（诊断日志）。
 *   fingerprint：测试注入点，缺省走真实指纹链。
 * @returns {Promise<string>}
 */
export async function getOrCreateDeviceId(filePath, options = {}) {
  const existing = await readDeviceIdRecord(filePath, options);
  if (existing && existing.version === DEVICE_ID_FILE_VERSION) return existing.deviceId;
  const fingerprint = options.fingerprint ?? deriveFingerprintIdentity;
  const identity = (await fingerprint()) ?? { deviceId: randomUUID(), source: "random" };
  await writeDeviceIdAtomic(filePath, identity);
  if (existing) {
    options.onRecompute?.(`device-id: legacy record (v${existing.version}) recomputed, source=${identity.source}`);
  }
  return identity.deviceId;
}
