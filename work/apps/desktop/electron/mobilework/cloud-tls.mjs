// 4.4（反馈）/ 4.5（云犀平台）/ 4.6（OTA 与数据上报）范围内云端域名 + HTTPS 的
// 进程级信任锚。
//
// 随安装包携带的 CMCA 内部根证书只喂给**本应用自己的 Node 栈**（undici dispatcher）
// 与**本应用创建的 Node/Bun 子进程**（`NODE_EXTRA_CA_CERTS`），不写入操作系统信任库；
// Chromium 网络栈与系统浏览器打开的页面仍依赖企业 OS 信任预置（MDM/GPO）。
//
// 路径口径：dev（MOBILEWORK_DEV_MODE=1）优先仓库 `resources/tls/...`；打包态优先
// `<resources>/tls/...`（electron-builder extraResources），另一侧作为回退。
// 证书文件缺失时**不伪造信任**：cloudFetch 退回原生 fetch，子进程也不注入
// `NODE_EXTRA_CA_CERTS` —— 此时 https 域名请求按默认校验失败，由调用方呈现网络
// 错误，而不是静默降级到不安全行为。

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Agent, fetch as undiciFetch } from "undici";

const PEM_FILE_NAME = "mobilework-cloud-root-ca.pem";
const RESOURCE_RELATIVE_PATH = path.join("resources", "tls", PEM_FILE_NAME);
const PACKAGED_RELATIVE_PATH = path.join("tls", PEM_FILE_NAME);

const desktopRoot = fileURLToPath(new URL("../..", import.meta.url));

/** @type {string|null|undefined} undefined = 尚未解析 */
let cachedCaPath;

/**
 * 解析随包根证书的绝对路径。
 * @returns {string|null} 不存在时返回 null（调用方按“无自定义信任锚”处理）。
 */
export function resolveCloudRootCaPath() {
  if (cachedCaPath !== undefined) return cachedCaPath;
  const packaged = process.resourcesPath
    ? path.join(process.resourcesPath, PACKAGED_RELATIVE_PATH)
    : null;
  const dev = path.join(desktopRoot, RESOURCE_RELATIVE_PATH);
  const candidates = process.env.MOBILEWORK_DEV_MODE === "1"
    ? [dev, packaged]
    : [packaged, dev];
  cachedCaPath = candidates.find((candidate) => Boolean(candidate) && existsSync(candidate)) ?? null;
  return cachedCaPath;
}

/** @type {string|null|undefined} undefined = 尚未读取 */
let cachedCaPem;

/** @returns {string|null} */
function readCloudRootCaPem() {
  if (cachedCaPem !== undefined) return cachedCaPem;
  const caPath = resolveCloudRootCaPath();
  if (!caPath) {
    cachedCaPem = null;
    return cachedCaPem;
  }
  try {
    cachedCaPem = readFileSync(caPath, "utf8");
  } catch (error) {
    console.warn(
      `[cloud-tls] 读取根证书失败（${caPath}）：${error instanceof Error ? error.message : String(error)}`,
    );
    cachedCaPem = null;
  }
  return cachedCaPem;
}

/** @type {Agent|null|undefined} undefined = 尚未创建 */
let cachedDispatcher;

/**
 * 带随包根证书的 undici Agent；根证书缺失时返回 null。
 * @returns {Agent|null}
 */
export function cloudDispatcher() {
  if (cachedDispatcher !== undefined) return cachedDispatcher;
  const ca = readCloudRootCaPem();
  if (!ca) {
    cachedDispatcher = null;
    return cachedDispatcher;
  }
  cachedDispatcher = new Agent({ connect: { ca } });
  return cachedDispatcher;
}

/**
 * 带随包根证书的 fetch：供 4.4/4.5/4.6 范围内 https 请求使用。
 * 根证书缺失时退回原生 fetch（保持旧行为，不伪造信任）。
 *
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function cloudFetch(input, init) {
  const dispatcher = cloudDispatcher();
  if (!dispatcher) return fetch(input, init);
  const undiciInput = /** @type {Parameters<typeof undiciFetch>[0]} */ (input);
  const undiciInit = /** @type {Parameters<typeof undiciFetch>[1]} */ ({ ...init, dispatcher });
  return /** @type {Promise<Response>} */ (undiciFetch(undiciInput, undiciInit));
}

/**
 * 给子进程 env 补 `NODE_EXTRA_CA_CERTS`：让内嵌 server / 引擎 / 技能 shell 信任
 * 随包根证书（4.6 数据上报插件在引擎进程内出网）。用户已显式设置时以用户为准。
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv} 同一个 env 对象（便于链式调用）
 */
export function applyCloudTlsEnv(env) {
  if (env.NODE_EXTRA_CA_CERTS !== undefined) return env;
  const caPath = resolveCloudRootCaPath();
  if (caPath) env.NODE_EXTRA_CA_CERTS = caPath;
  return env;
}
