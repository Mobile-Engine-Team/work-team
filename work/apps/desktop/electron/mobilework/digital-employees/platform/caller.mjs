import { gatewayPathPrefix } from "../../endpoints.mjs";
import fs from "node:fs";
import { mkdtemp, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";

import { nodeReadableFromWeb } from "../../web-stream.mjs";
import { pipeline } from "node:stream/promises";

import { gatewayOrigin } from "../../endpoints.mjs";
import { digitalEmployeePlatformBase } from "./base.mjs";
import { digitalEmployeeLogger } from "../logger.mjs";
import {
  agentDeleteRequestSchema,
  agentDeleteResponseSchema,
  agentDownloadResponseSchema,
  agentDownloadUrlRequestSchema,
  agentResponseEnvelopeSchema,
} from "./dto.mjs";

/** @typedef {import("zod").output<typeof agentDownloadUrlRequestSchema>} AgentDownloadRequest */
/** @typedef {import("zod").output<typeof agentDownloadResponseSchema>["data"] & { url: string }} AgentDownloadInfo */
/** @typedef {AgentDownloadInfo & { filePath: string }} DownloadedAgentInfo */
/** @typedef {import("zod").output<typeof agentDeleteRequestSchema>} AgentDeleteRequest */
/** @typedef {import("zod").output<typeof agentDeleteResponseSchema>["data"]} AgentDeleteResult */
/** @typedef {{ onProgress?: (progress: number) => void | Promise<void> }} DownloadProgressOptions */

// 数智员工平台 HTTP 接口调用模块。

const SUCCESS_CODE = 200;
const DOWNLOAD_DIRECTORY_PREFIX = "mobilework-digital-employee-";
const DOWNLOAD_ENDPOINT = Object.freeze({
  path: "/created/download-url",
  requestSchema: agentDownloadUrlRequestSchema,
  responseSchema: agentDownloadResponseSchema,
});
const DELETE_ENDPOINT = Object.freeze({
  path: "/delete",
  requestSchema: agentDeleteRequestSchema,
  responseSchema: agentDeleteResponseSchema,
});

/**
 * 从尚未完成契约校验的响应体中安全读取平台提示，供 HTTP 状态或业务码错误场景使用。
 *
 * @param {unknown} body 平台原始响应体。
 * @returns {string} 去除首尾空白的提示；字段不存在或类型错误时返回空串。
 */
function readMessage(body) {
  if (!body || typeof body !== "object") return "";
  const message = Reflect.get(body, "msg");
  return typeof message === "string" ? message.trim() : "";
}

/**
 * 校验平台文件名可安全地作为当前临时目录下的单个文件名使用。
 *
 * @param {string} fileName 平台返回的文件名。
 * @returns {string} 通过校验的原文件名。
 * @throws {Error} 文件名包含路径、非法字符或 Windows 保留名时抛出。
 */
function validateDownloadFileName(fileName) {
  const windowsStem = fileName.split(".", 1)[0].toUpperCase();
  const isWindowsReserved = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(windowsStem);
  if (
    fileName === "."
    || fileName === ".."
    || path.basename(fileName) !== fileName
    || path.win32.basename(fileName) !== fileName
    || /[<>:"/\\|?*\u0000-\u001f]/.test(fileName)
    || /[. ]$/.test(fileName)
    || isWindowsReserved
  ) {
    throw new Error("数智员工平台返回了不安全的文件名");
  }
  return fileName;
}

/**
 * 校验：将平台返回的下载文件名统一为 zip 包扩展名。
 *
 * @param {string} fileName 平台返回的文件名。
 * @returns {string} 通过安全校验且以 .zip 结尾的文件名。
 */
function normalizeDownloadFileName(fileName) {
  const validatedFileName = validateDownloadFileName(fileName);
  if (/\.zip$/i.test(validatedFileName)) return validatedFileName;

  const extensionIndex = validatedFileName.lastIndexOf(".");
  const stem = extensionIndex > 0
    ? validatedFileName.slice(0, extensionIndex)
    : validatedFileName;
  return `${stem}.zip`;
}

/**
 * 尽力通知调用方下载进度。进度通知属于旁路能力，其异常不能破坏已完成的文件下载。
 *
 * @param {DownloadProgressOptions["onProgress"]} onProgress 由上层注入的进度回调。
 * @param {number} progress 0-99 的整数进度。
 */
function reportDownloadProgress(onProgress, progress) {
  if (!onProgress) return;
  try {
    Promise.resolve(onProgress(progress)).catch(() => {});
  } catch {
    // 同步回调异常同样隔离，下载结果仍以网络和文件系统操作为准。
  }
}

/**
 * 读取响应声明的文件总字节数；缺失或非法时返回 null，下载仍可继续。
 *
 * @param {Response} response 文件下载响应。
 * @returns {number | null}
 */
function readContentLength(response) {
  const value = response.headers.get("Content-Length");
  if (!value || !/^\d+$/.test(value)) return null;
  const totalBytes = Number(value);
  return Number.isSafeInteger(totalBytes) && totalBytes > 0 ? totalBytes : null;
}

/**
 * 将平台返回的相对下载路径挂到网关 origin 下；完整 HTTP(S) 地址保持原样。
 *
 * @param {string} rawUrl 平台返回的下载地址。
 * @param {() => string | null} resolveGatewayOrigin 网关 origin 解析器。
 * @returns {string} 可直接交给 fetch 的绝对 HTTP(S) 地址。
 */
function resolveDownloadUrl(rawUrl, resolveGatewayOrigin) {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;

  const origin = resolveGatewayOrigin();
  if (!origin) throw new Error("数智员工平台下载地址无法解析（缺少网关地址）");
  try {
    const pathWithPrefix = `${gatewayPathPrefix()}${rawUrl}`
    return new URL(pathWithPrefix, `${origin}/`).toString();
  } catch (cause) {
    throw new Error("数智员工平台返回了无效的下载地址", { cause });
  }
}

/**
 * 将 Fetch 响应体以流的方式写入临时文件，并拒绝没有内容的下载结果。
 *
 * @param {Response} response 文件下载响应。
 * @param {string} partialPath 尚未对调用方可见的临时文件路径。
 * @param {DownloadProgressOptions} [options] 可选下载进度回调配置。
 * @returns {Promise<void>}
 * @throws {Error} 响应体为空、流读取失败或文件写入失败时抛出。
 */
async function writeResponseToFile(response, partialPath, { onProgress } = {}) {
  if (!response.body) throw new Error("数智员工文件下载响应为空");

  const totalBytes = readContentLength(response);
  let loadedBytes = 0;
  let lastProgress = -1;
  const progressStream = new Transform({
    transform(chunk, _encoding, callback) {
      loadedBytes += chunk.byteLength;
      if (totalBytes) {
        // 99 表示文件已完整落盘；流式写入阶段最多报告 98。
        const progress = Math.min(98, Math.floor((loadedBytes / totalBytes) * 99));
        if (progress !== lastProgress) {
          lastProgress = progress;
          reportDownloadProgress(onProgress, progress);
        }
      }
      callback(null, chunk);
    },
  });

  await pipeline(
    nodeReadableFromWeb(response.body),
    progressStream,
    fs.createWriteStream(partialPath, { flags: "wx", mode: 0o600 }),
  );
  if ((await stat(partialPath)).size === 0) throw new Error("数智员工文件下载结果为空");
}

/**
 * 创建平台调用器
 *
 * @param {object} [dependencies]
 * @param {typeof fetch} [dependencies.fetchImpl]
 * @param {{ baseUrl: () => string, accessToken: () => Promise<string> }} [dependencies.platformBase]
 * @param {() => string | null} [dependencies.gatewayOriginImpl] 网关 origin 解析器，用于补全相对下载路径。
 * @param {string} [dependencies.downloadParent]
 * @returns {{
 *   getAgentDownloadInfo: (payload: AgentDownloadRequest) => Promise<AgentDownloadInfo>,
 *   downloadAgent: (downloadInfo: AgentDownloadInfo, options?: DownloadProgressOptions) => Promise<DownloadedAgentInfo>,
 *   deleteDigitalEmployee: (payload: AgentDeleteRequest) => Promise<AgentDeleteResult>
 * }} 平台调用接口。
 */
export function createDigitalEmployeePlatformCaller({
  fetchImpl = globalThis.fetch,
  platformBase = digitalEmployeePlatformBase,
  gatewayOriginImpl = gatewayOrigin,
  downloadParent = os.tmpdir(),
} = {}) {
  /**
   * 调用一个数智员工平台 POST 接口。先校验请求，再依次处理 HTTP 状态、业务码和成功响应契约。
   * 该函数不自动重试，避免删除等具有副作用的请求被重复执行。
   *
   * @template TRequest, TData
   * @param {{
   *   path: string,
   *   requestSchema: import("zod").ZodType<TRequest>,
   *   responseSchema: import("zod").ZodType<{ code: number, msg?: string | null, data: TData }>
   * }} endpoint 接口路径及其请求、成功响应 Schema。
   * @param {TRequest} payload 未校验的调用参数。
   * @returns {Promise<TData>} 已按对应成功响应 Schema 校验的 data 字段。
   */
  async function post(endpoint, payload) {
    const request = endpoint.requestSchema.parse(payload);
    const accessToken = await platformBase.accessToken();
    const url = `${platformBase.baseUrl()}${endpoint.path}`;
    const headers = new Headers({
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    });
    digitalEmployeeLogger.info("调用数智员工平台接口", { method: "POST", url,});
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
      });
    } catch (cause) {
      throw new Error("数智员工平台请求失败", { cause });
    }

    let body;
    try {
      body = await response.json();

      digitalEmployeeLogger.info("数智员工平台响应体", {
          url,
          body,
      });

    } catch (cause) {
      throw new Error(`数智员工平台返回了无效 JSON（HTTP ${response.status}）`, { cause });
    }

    const platformMessage = readMessage(body);
    if (!response.ok) {
      const suffix = platformMessage ? `：${platformMessage}` : "";
      throw new Error(`数智员工平台请求失败（HTTP ${response.status}）${suffix}`);
    }

    const envelope = agentResponseEnvelopeSchema.safeParse(body);
    if (!envelope.success) {
      throw new Error("数智员工平台返回数据不符合接口契约", { cause: envelope.error });
    }
    if (envelope.data.code !== SUCCESS_CODE) {
      const suffix = platformMessage ? `：${platformMessage}` : "";
      throw new Error(`数智员工平台请求失败（业务码 ${envelope.data.code}）${suffix}`);
    }

    const parsed = endpoint.responseSchema.safeParse(body);
    if (!parsed.success) {
      throw new Error("数智员工平台返回数据不符合接口契约", { cause: parsed.error });
    }
    return parsed.data.data;
  }

  /**
   * 从平台给出的完整下载地址获取文件，并保存到独立临时目录。
   * 下载请求不携带平台 Bearer token；成功路径由后续安装流程负责清理。
   *
   * @param {{ fileName: string, url: string }} downloadInfo 已校验的下载元数据。
   * @param {DownloadProgressOptions} [options] 可选下载进度回调配置。
   * @returns {Promise<string>} 下载完成后的绝对文件路径。
   * @throws {Error} 文件名不安全、下载失败或本地写入失败时抛出。
   */
  async function downloadToLocal(downloadInfo, { onProgress } = {}) {
    const fileName = validateDownloadFileName(downloadInfo.fileName);
    let response;
    try {
      // 下载地址可能指向独立文件服务，不能把平台 Bearer token 泄露给该域名。
      response = await fetchImpl(downloadInfo.url, {
        method: "GET",
        headers: new Headers({ Accept: "application/octet-stream, */*" }),
      });
    } catch (cause) {
      throw new Error("数智员工文件下载失败", { cause });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`数智员工文件下载失败（HTTP ${response.status}）`);
    }

    let downloadDirectory;
    try {
      downloadDirectory = await mkdtemp(path.join(downloadParent, DOWNLOAD_DIRECTORY_PREFIX));
      const filePath = path.join(downloadDirectory, fileName);
      const partialPath = path.join(downloadDirectory, ".download.part");
      // 先写同目录临时文件，再原子改名，调用方永远不会拿到半成品路径。
      await writeResponseToFile(response, partialPath, { onProgress });
      await rename(partialPath, filePath);
      digitalEmployeeLogger.info("数智员工文件下载完成", { filePath });
      reportDownloadProgress(onProgress, 99);
      return filePath;
    } catch (cause) {
      if (downloadDirectory) await rm(downloadDirectory, { recursive: true, force: true });
      const message = cause instanceof Error ? cause.message : "数智员工文件保存失败";
      throw new Error(message, { cause });
    }
  }

  return Object.freeze({
    /** 获取 Agent 下载元数据，不执行本地落盘。 */
    async getAgentDownloadInfo(payload) {
      const rawDownloadInfo = await post(DOWNLOAD_ENDPOINT, payload);
      return Object.freeze({
        ...rawDownloadInfo,
        fileName: normalizeDownloadFileName(rawDownloadInfo.fileName),
        url: resolveDownloadUrl(rawDownloadInfo.url, gatewayOriginImpl),
      });
    },

    async downloadAgent(downloadInfo, options = {}) {
      const filePath = await downloadToLocal(downloadInfo, options);
      return Object.freeze({ ...downloadInfo, filePath });
    },

    /** 调用具有副作用的删除接口；本层只发送一次。 */
    deleteDigitalEmployee(payload) {
      return post(DELETE_ENDPOINT, payload);
    },
  });
}

const caller = createDigitalEmployeePlatformCaller();

/**
 * 获取下载信息并将文件保存到独立临时目录。成功文件的清理由后续安装流程负责。
 *
 * @param {AgentDownloadRequest} payload 下载接口参数；agentId 必须为非空字符串。
 * @returns {Promise<AgentDownloadInfo>} 平台下载信息。
 */
export function getAgentDownloadInfo(payload) {
  return caller.getAgentDownloadInfo(payload);
}

/**
 * 将已获取的下载信息保存到独立临时目录。成功文件的清理由后续安装流程负责。
 *
 * @param {AgentDownloadInfo} downloadInfo 已校验的下载元数据。
 * @param {DownloadProgressOptions} [options] 可选进度回调；仅报告下载阶段的 0-99，最终 100 由后续安装流程负责。
 * @returns {Promise<DownloadedAgentInfo>} 平台下载信息及本地文件绝对路径。
 */
export function downloadAgent(downloadInfo, options = {}) {
  return caller.downloadAgent(downloadInfo, options);
}

/**
 * 删除当前登录用户创建的数智员工；请求具有副作用，不在本层自动重试。
 *
 * @param {AgentDeleteRequest} payload 删除接口参数；agentId 须必为整数。
 * @returns {Promise<AgentDeleteResult>} 平台响应的 data 字段。
 */
export function deleteDigitalEmployee(payload) {
  return caller.deleteDigitalEmployee(payload);
}
