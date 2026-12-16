// ── Update transaction journal ──────────────────────────────────────────
// 更新事务文件的原子读写(schemaVersion: 4)。客户端不自动安装,事务记录的是
// 「下载 → 校验 → 等待用户手动安装」这一生命周期:主进程状态机和原子事务文件
// 是更新生命周期的单一事实源。下载完成且校验通过后落盘记录,重启后据此恢复
// 「已下载待安装」状态(强制更新时凭 force=true 恢复阻断),安装完成后的新版本
// 启动时由 resume 逻辑检测到版本已更新并清除记录。
//
// 单活动事务实现选择:固定路径单文件。事务文件路径由调用方决定
// (<系统临时目录>/<updateDirName>/control/update-transaction.json,布局见
// recovery-paths.mjs),同一设备同一环境只有一个路径,天然单活动事务;写入采用
// 「临时文件 + fsync + 原子 rename」,任何时刻文件要么是完整的旧事务,要么是
// 完整的新事务。
//
// 安全约束:序列化为白名单字段提取 —— token、密钥、用户数据内容等非契约字段
// 一律不落盘;downloadUrl 若存在,只保留剥离 query/凭证后的裸 URL。

import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { UPDATE_PRIVATE_DIR_MODE } from "./recovery-paths.mjs";

/**
 * 事务 schema 版本。5：删除 currentVersionCode / targetVersionCode（云端确认
 * check-update 不返回 versionCode，版本高低改按 targetProductVersion 的命名规则
 * 比较）；读取旧文件时多余字段忽略，缺失 targetProductVersion 的旧事务在 resume
 * 阶段按「无法比较」清除。4：新增 betaOnly（内测专用发布标注，重启后恢复
 * 「升级就绪」提示文案用）；旧版本（3）写入的文件缺该字段，读取时按 false 处理，
 * 向后兼容。
 */
export const TRANSACTION_SCHEMA_VERSION = 5;

/**
 * 剥离下载 URL 的敏感部分:query(预签名签名参数等)、hash、userinfo 凭证。
 * 保留 scheme + host + pathname。URL 不可解析时抛 TypeError(数据错误显式暴露)。
 * @param {string} url
 * @returns {string}
 */
export function stripSensitiveQuery(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError(`transaction: invalid download URL: ${String(url)}`);
  }
  parsed.search = "";
  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  return parsed.toString();
}

/**
 * 白名单序列化。只保留契约字段,未知字段(可能含 token/密钥/用户数据)一律丢弃;
 * downloadUrl 落盘前剥离 query。
 * @param {object} txn
 * @returns {object} 可安全落盘的事务对象
 */
export function serializeTransaction(txn) {
  if (!txn || typeof txn !== "object" || Array.isArray(txn)) {
    throw new TypeError("transaction: expected an object");
  }
  const artifact = txn.artifact && typeof txn.artifact === "object" ? txn.artifact : {};

  const out = {
    schemaVersion: TRANSACTION_SCHEMA_VERSION,
    transactionId: txn.transactionId ?? null,
    appCode: txn.appCode ?? null,
    targetProductVersion: txn.targetProductVersion ?? null,
    state: txn.state ?? null,
    createdAt: txn.createdAt ?? null,
    updatedAt: txn.updatedAt ?? null,
    force: txn.force === true,
    betaOnly: txn.betaOnly === true,
    releaseNote: txn.releaseNote ?? null,
    updateDate: txn.updateDate ?? null,
    artifact: {
      expectedSize: artifact.expectedSize ?? null,
      packageMd5: artifact.packageMd5 ?? null,
      packagePath: artifact.packagePath ?? null,
      fileName: artifact.fileName ?? null,
    },
  };

  // downloadUrl 非契约字段,但允许存在:仅保留剥离敏感部分的裸 URL。
  if (txn.downloadUrl != null) {
    out.downloadUrl = stripSensitiveQuery(txn.downloadUrl);
  }

  return out;
}

/**
 * 原子写事务文件:临时文件 + fsync + rename。路径由调用方传入(可测)。
 * @param {string} filePath 事务文件绝对路径
 * @param {object} txn 事务对象(经白名单序列化后落盘)
 */
export async function writeTransaction(filePath, txn) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: UPDATE_PRIVATE_DIR_MODE });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(serializeTransaction(txn), null, 2)}\n`;
  const handle = await open(tmp, "w");
  try {
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync(); // fsync:确保数据落盘后再 rename
    } finally {
      await handle.close();
    }
    await rename(tmp, filePath); // 原子替换
  } catch (err) {
    // 临时目录可能写满,失败的半成品不留在里面继续占空间。
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/**
 * 读事务文件。文件不存在返回 null(无活动事务);存在但损坏抛错(由调用方
 * 决策处理,静默返回 null 会丢失活动事务语义)。
 * @param {string} filePath
 * @returns {Promise<object | null>}
 */
export async function readTransaction(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`transaction: corrupt transaction file: ${filePath}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`transaction: invalid transaction file: ${filePath}`);
  }
  return parsed;
}

/**
 * 清除事务文件(幂等:文件不存在时不报错)。
 * @param {string} filePath
 */
export async function clearTransaction(filePath) {
  try {
    await unlink(filePath);
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
}
