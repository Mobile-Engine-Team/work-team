#!/usr/bin/env node
/**
 * MobileWork 客户端自动更新 —— 本地 mock 云侧更新服务器（fixture）。
 *
 * 模拟《软件升级接口详细设计 V1.0》的三个接口（版本检测 / 下载 / 下载完成报告），
 * 并用 HTTP Range 提供真实的安装包文件，供客户端下载器（断点续传）与校验器联调。
 * 仅依赖 Node 内置模块（node:http / node:fs / node:crypto / node:path / node:url）。
 *
 * 用法：
 *   node apps/desktop/scripts/fixtures/update-mock-server.mjs \
 *     --artifact <安装包绝对路径> [--port <端口>] [--host <host>]
 *   - --artifact 必填；--port 缺省 0（系统分配随机端口，启动日志打印实际地址）。
 *   - 环境变量 MOCK_UPDATE_SCENARIO 控制场景（缺省 normal，取值语义见下表）。
 *   - 环境变量 MOCK_UPDATE_REPORT_FILE 覆盖上报文件路径（缺省 <本目录>/.update-report.jsonl，
 *     按行追加；测试请指向临时目录，避免在仓库内产生文件）。
 *
 * 端点（协议 V1.0）：
 *   POST /ota/management/api/v1/app/check-update     → 协议响应（字段契约见下）
 *   GET  /ota/management/api/v1/app/download?...     → 302 重定向到 /download/*（模拟 nginx）；
 *                                       过期/非法返回 403，人数满返回 429
 *   GET  /download/*                  → 安装包字节；支持 Range（200 / 206 / 416），
 *                                       返回 ETag 与 Accept-Ranges: bytes
 *   POST /ota/management/api/v1/app/download/report  → 接收 { userId, deviceId, id, version, status }，
 *                                       追加写入 JSONL（每行一条，自动带 receivedAt）
 *   GET  /health                      → { ok, scenario, packageSize, packageMd5, reportCount }
 *
 * check-update 响应字段契约（协议 V1.0，冻结，字段名不得改；云端不下发 versionCode）：
 *   hasUpdate: boolean       canDownload: boolean      latestVersion: string
 *   packageMd5: string       packageSize: number       downloadUrl: string
 *   updateDesc: string       message?: string          retryAfter?: number
 *   id: number               升级记录 id：check-update 下发，download/report 原样回传
 *   releaseType?: number     版本类型（可选）：1 内测 / 2 普通 / 3 内测和普通；客户端的
 *    「升级就绪」卡片只在明确为 1 时把标题标注成内测版（beta 场景下发该字段）
 *
 * MOCK_UPDATE_SCENARIO 取值语义（normal 基线：hasUpdate=true, canDownload=true）：
 *   normal            有更新，一切正常（基线场景）。
 *   no-update         无更新：hasUpdate=false + message。
 *   throttled         名额已满：hasUpdate=true, canDownload=false, retryAfter=60。
 *   url-expired       downloadUrl 带已过期 expires，下载返回 403。
 *   version-changed   latestVersion 与 normal 不同（模拟服务端发布新版本）。
 *   size-changed      packageSize 比真实文件大 1（客户端按大小校验将失败）。
 *   md5-changed       packageMd5 与真实文件不一致（末位 hex 翻转）。
 *   download-throttled check 正常但下载接口返回 429（下载人数已满）。
 *   force             强制更新：isForceUpdate=true（发现即弹不可关闭弹窗）。
 *   beta              内测版发布：releaseType=1（完成提示标题标注「（内测版）」）。
 *   download-host-blocked downloadUrl 指向白名单外的主机（客户端应在探测/下载前拒绝）。
 */
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_VERSION = "MW-V1.0.2";
const VERSION_CHANGED_VERSION = "MW-V1.1.0";
/** 下载 URL 的占位参数（不随 check-update 响应下发；客户端把它当不透明 URL 使用）。 */
export const DEFAULT_VERSION_CODE = 100;
/** 升级记录 id（check-update 下发、download/report 回传）；version-changed 场景视作新记录 +1。 */
export const DEFAULT_RELEASE_ID = 5501;

export const SCENARIOS = Object.freeze({
  normal: "有更新（基线）：canDownload=true",
  "no-update": "无更新：hasUpdate=false",
  throttled: "名额已满：hasUpdate=true, canDownload=false, retryAfter=60",
  "url-expired": "下载 URL 过期：expires 为过去时间，下载返回 403",
  "version-changed": "版本变化：latestVersion 与 normal 不同",
  "size-changed": "packageSize 与真实文件不一致（+1 字节）",
  "md5-changed": "packageMd5 与真实文件不一致（末位 hex 翻转）",
  "download-throttled": "下载接口返回 429（下载人数已满）",
  force: "强制更新：isForceUpdate=true",
  beta: "内测版发布：releaseType=1（完成提示标题标注「（内测版）」）",
  "download-host-blocked": "下载地址指向白名单外主机（客户端应拒绝交付）",
});

const RELEASE_NOTES = Object.freeze({
  normal: "Mock 基线：有更新，下载地址有效。",
  "no-update": "Mock：当前已是最新版本，无需更新。",
  throttled: "Mock：当前下载人数已满，请稍后再试。",
  "url-expired": "Mock：下载地址已过期，请重新发起检查换取新地址。",
  "version-changed": "Mock：服务端发布了新版本。",
  "size-changed": "Mock：清单声明的大小与实际安装包不一致（+1 字节），用于大小校验失败联调。",
  "md5-changed": "Mock：清单声明的 MD5 与实际安装包不一致，用于 MD5 校验失败联调。",
  "download-throttled": "Mock：下载接口返回 429（下载人数已满）。",
  force: "Mock：该版本为强制更新，下载完成后直接弹出更新日志弹窗。",
  beta: "Mock：该版本为内测专用发布，完成提示标题标注「（内测版）」。",
  "download-host-blocked": "Mock：下载地址指向白名单外主机，客户端应在探测/下载前拒绝。",
});

// check-update 响应冻结契约字段（8 个，字段名不得改；云端不下发 versionCode）；mock 单测按此清单断言响应齐备。
export const RESPONSE_FIELDS = Object.freeze([
  "hasUpdate",
  "canDownload",
  "latestVersion",
  "downloadUrl",
  "packageMd5",
  "packageSize",
  "updateDesc",
  "id",
]);

const DEFAULT_REPORT_FILE = fileURLToPath(new URL(".update-report.jsonl", import.meta.url));

const USAGE = `用法：
  node apps/desktop/scripts/fixtures/update-mock-server.mjs \\
    --artifact <安装包绝对路径> [--port <端口>] [--host <host>]

参数：
  --artifact <path>   必填。本地安装包绝对路径，用于计算 packageSize/packageMd5 并提供下载。
  --port <port>       监听端口，缺省 0（系统分配随机端口，启动日志打印实际地址）。
  --host <host>       监听地址，缺省 127.0.0.1。
  --help              打印本帮助。

环境变量：
  MOCK_UPDATE_SCENARIO=<场景>      场景开关，缺省 normal（取值语义见文件头部注释）。
  MOCK_UPDATE_VERSION=<版本>      覆盖 check-update 的 latestVersion（缺省 MW-V1.0.2）。
  MOCK_UPDATE_VERSION_CODE=<整数> 覆盖下载 URL 的占位 versionCode 参数（不随 check-update 响应下发）。
  MOCK_UPDATE_REPORT_FILE=<路径>  上报落盘文件，缺省 <本目录>/.update-report.jsonl。`;

function normalizeScenario(value) {
  if (!Object.hasOwn(SCENARIOS, value)) {
    throw new Error(`unknown MOCK_UPDATE_SCENARIO "${value}", supported: ${Object.keys(SCENARIOS).join(", ")}`);
  }
  return value;
}

function flipLastHexChar(hex) {
  const last = hex[hex.length - 1];
  return hex.slice(0, -1) + (last === "0" ? "1" : "0");
}

function record(req, pathname) {
  console.log(`[update-mock] ${req.method} ${pathname}`);
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

/**
 * 解析单个 Range 头（RFC 7233 §5）。返回：
 *   { kind: "none" }            无 Range
 *   { kind: "invalid" }         无法解析（应忽略 Range，返回 200 全量）
 *   { kind: "unsatisfiable" }   起点超出文件大小（应返回 416）
 *   { kind: "ok", start, end }  满足的字节区间（闭区间，end <= size-1）
 */
export function parseRange(header, size) {
  if (!header) return { kind: "none" };
  const unitMatch = /^bytes=(.*)$/i.exec(header.trim());
  if (!unitMatch) return { kind: "invalid" };
  const firstRange = unitMatch[1].split(",")[0]?.trim();
  if (!firstRange || !firstRange.includes("-")) return { kind: "invalid" };
  const [startPart, endPart] = firstRange.split("-", 2);
  if (startPart === "" && endPart === "") return { kind: "invalid" };

  if (startPart === "") {
    // 后缀范围 bytes=-N：取最后 N 字节
    const suffix = Number(endPart);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "invalid" };
    return { kind: "ok", start: Math.max(size - suffix, 0), end: size - 1 };
  }

  const start = Number(startPart);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: "invalid" };
  if (start >= size) return { kind: "unsatisfiable" };

  let end = size - 1;
  if (endPart !== "") {
    const parsedEnd = Number(endPart);
    if (!Number.isSafeInteger(parsedEnd)) return { kind: "invalid" };
    if (parsedEnd < start) return { kind: "unsatisfiable" };
    end = Math.min(parsedEnd, size - 1);
  }
  return { kind: "ok", start, end };
}

/**
 * 按场景构造 check-update 响应（协议 V1.0 字段）。
 * origin 为服务地址，downloadUrl 指向本服务的下载接口（302 到 /download/*）。
 *
 * version 可覆盖缺省版本（DEFAULT_VERSION），用于让 mock 声明的版本与真实升级包
 * 一致；versionCode 只用于下载 URL 的占位参数，不随响应下发（云端已确认不返回
 * latestVersionCode，客户端按 latestVersion 命名规则判新旧）。
 */
export function buildCheckResponse({ scenario = "normal", origin, packageMd5, packageSize, now = Date.now(), version, versionCode }) {
  const name = normalizeScenario(scenario);
  const baseVersion = version ?? DEFAULT_VERSION;
  const baseVersionCode = versionCode ?? DEFAULT_VERSION_CODE;
  const resolvedVersion = name === "version-changed" ? VERSION_CHANGED_VERSION : baseVersion;
  // 升级记录 id：与 versionCode 分开取值；新版本即新记录。
  const releaseId = name === "version-changed" ? DEFAULT_RELEASE_ID + 1 : DEFAULT_RELEASE_ID;

  if (name === "no-update") {
    return { hasUpdate: false, message: "已是最新版本" };
  }

  // 名额已满：有新版但不可下载，无 downloadUrl/md5/size。
  if (name === "throttled") {
    return {
      hasUpdate: true,
      canDownload: false,
      latestVersion: resolvedVersion,
      message: "当前下载人数已满，请稍后再试",
      retryAfter: 60,
    };
  }

  // 白名单外主机：客户端必须在探测/下载之前拒绝，真实下载接口不会被命中。
  const downloadUrl =
    name === "download-host-blocked"
      ? new URL("http://download.example.com/mock/package.bin")
      : new URL(`/ota/management/api/v1/app/download`, origin);
  downloadUrl.searchParams.set("userId", "U10001");
  downloadUrl.searchParams.set("versionCode", String(baseVersionCode));
  const expires = Math.floor(now / 1000) + (name === "url-expired" ? -60 : 3600);
  downloadUrl.searchParams.set("expires", String(expires));

  return {
    hasUpdate: true,
    canDownload: true,
    latestVersion: resolvedVersion,
    downloadUrl: downloadUrl.toString(),
    packageMd5: name === "md5-changed" ? flipLastHexChar(packageMd5) : packageMd5,
    packageSize: name === "size-changed" ? packageSize + 1 : packageSize,
    updateDesc: RELEASE_NOTES[name],
    isForceUpdate: name === "force",
    updateDate: "2026/11/04",
    // 版本类型：beta 场景下发 1（内测专用发布）→ 客户端完成提示标题标注「（内测版）」；
    // 其余场景不下发该可选字段（等同 2/3：按普通发布不标注）。
    ...(name === "beta" ? { releaseType: 1 } : {}),
    id: releaseId,
  };
}

/** 下载接口（GET /ota/management/api/v1/app/download）：校验后 302 重定向到 nginx（/download/*）。 */
function handleDownloadApi(req, res, url, { scenario }) {
  const name = normalizeScenario(scenario);

  // 下载人数已满（429）：模拟下载阶段名额被占。
  if (name === "download-throttled") {
    json(res, 429, { error: "download_throttled", message: "当前下载人数已满，请稍后再试" });
    return;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresRaw = url.searchParams.get("expires");
  if (expiresRaw !== null) {
    const expires = Number(expiresRaw);
    if (Number.isFinite(expires) && expires < nowSeconds) {
      json(res, 403, { error: "download_url_expired", expires, now: nowSeconds });
      return;
    }
  }

  const versionCode = url.searchParams.get("versionCode") ?? "0";
  res.writeHead(302, {
    location: `/download/mobilework-update-${versionCode}.deb`,
  });
  res.end();
}

/** nginx 角色：提供安装包字节，支持 Range。 */
function handleDownload(req, res, url, { filePath, packageMd5, packageSize }) {
  const baseHeaders = {
    "access-control-allow-origin": "*",
    etag: `"${packageMd5}"`,
    "accept-ranges": "bytes",
    "content-type": "application/octet-stream",
  };
  const range = parseRange(req.headers.range ?? "", packageSize);

  if (range.kind === "invalid") {
    res.writeHead(200, { ...baseHeaders, "content-length": String(packageSize) });
    createReadStream(filePath).pipe(res);
    return;
  }
  if (range.kind === "unsatisfiable") {
    res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${packageSize}`, "content-length": "0" });
    res.end();
    return;
  }
  if (range.kind === "none") {
    res.writeHead(200, { ...baseHeaders, "content-length": String(packageSize) });
    createReadStream(filePath).pipe(res);
    return;
  }

  const { start, end } = range;
  res.writeHead(206, {
    ...baseHeaders,
    "content-range": `bytes ${start}-${end}/${packageSize}`,
    "content-length": String(end - start + 1),
  });
  createReadStream(filePath, { start, end }).pipe(res);
}

/**
 * 创建 mock 更新服务。启动时同步读取 --artifact 文件并计算 packageSize/packageMd5。
 * 返回 { server, scenario, packageMd5, packageSize }；调用方负责 listen/close。
 */
export function createUpdateMockServer({ artifactPath, scenario = "normal", reportFile = DEFAULT_REPORT_FILE, version, versionCode }) {
  const name = normalizeScenario(scenario);
  const artifactBuffer = readFileSync(artifactPath);
  const packageMd5 = createHash("md5").update(artifactBuffer).digest("hex");
  const packageSize = artifactBuffer.length;
  let reportCount = 0;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? DEFAULT_HOST}`);
      record(req, url.pathname);

      if (req.method === "OPTIONS") {
        json(res, 204, {});
        return;
      }

      if (req.method === "POST" && url.pathname === "/ota/management/api/v1/app/check-update") {
        json(res, 200, buildCheckResponse({
          scenario: name,
          origin: `http://${req.headers.host}`,
          packageMd5,
          packageSize,
          version,
          versionCode,
        }));
        return;
      }

      if (req.method === "GET" && url.pathname === "/ota/management/api/v1/app/download") {
        handleDownloadApi(req, res, url, { scenario: name });
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/download/")) {
        handleDownload(req, res, url, { filePath: artifactPath, packageMd5, packageSize });
        return;
      }

      if (req.method === "POST" && url.pathname === "/ota/management/api/v1/app/download/report") {
        // 测试夹具宽容语义：坏 JSON 也按空上报体落盘（真实客户端只发合法 JSON）。
        const body = await readJson(req).catch(() => ({}));
        const entry = { receivedAt: new Date().toISOString(), ...body };
        await mkdir(path.dirname(reportFile), { recursive: true });
        await appendFile(reportFile, `${JSON.stringify(entry)}\n`, "utf8");
        reportCount += 1;
        console.log(`[update-mock] report #${reportCount}`, JSON.stringify(entry));
        json(res, 200, { success: true, received: reportCount });
        return;
      }

      if (req.method === "GET" && url.pathname === "/health") {
        json(res, 200, { ok: true, scenario: name, packageSize, packageMd5, reportCount });
        return;
      }

      json(res, 404, { error: "not_found" });
    } catch (error) {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  return { server, scenario: name, packageMd5, packageSize };
}

function parseCliArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (!token.startsWith("--")) continue;
    const [flag, inlineValue] = token.split("=", 2);
    const key = flag.slice(2);
    let value = inlineValue;
    if (value === undefined) {
      index += 1;
      value = argv[index];
    }
    if (value === undefined) throw new Error(`missing value for ${flag}`);
    args[key] = value;
  }
  return args;
}

const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[update-mock] ${error.message}`);
    console.error(USAGE);
    process.exit(1);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!args.artifact) {
    console.error("[update-mock] 缺少必填参数 --artifact <安装包绝对路径>");
    console.error(USAGE);
    process.exit(1);
  }
  let port = 0;
  if (args.port !== undefined) {
    port = Number(args.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`[update-mock] 非法 --port: ${args.port}`);
      process.exit(1);
    }
  }
  const host = args.host ?? DEFAULT_HOST;
  const scenario = process.env.MOCK_UPDATE_SCENARIO ?? "normal";
  const version = process.env.MOCK_UPDATE_VERSION?.trim() || undefined;
  let versionCode;
  if (process.env.MOCK_UPDATE_VERSION_CODE !== undefined && process.env.MOCK_UPDATE_VERSION_CODE.trim() !== "") {
    versionCode = Number.parseInt(process.env.MOCK_UPDATE_VERSION_CODE, 10);
    if (!Number.isInteger(versionCode) || versionCode <= 0) {
      console.error(`[update-mock] 非法 MOCK_UPDATE_VERSION_CODE: ${process.env.MOCK_UPDATE_VERSION_CODE}`);
      process.exit(1);
    }
  }
  const { server, packageMd5, packageSize, scenario: resolvedScenario } = createUpdateMockServer({
    artifactPath: args.artifact,
    scenario,
    reportFile: process.env.MOCK_UPDATE_REPORT_FILE || undefined,
    version,
    versionCode,
  });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`[update-mock] listening on http://${host}:${address.port}`);
    console.log(`[update-mock] scenario=${resolvedScenario} packageSize=${packageSize} packageMd5=${packageMd5}`);
    if (version !== undefined || versionCode !== undefined) {
      console.log(`[update-mock] version=${version ?? DEFAULT_VERSION} versionCode=${versionCode ?? DEFAULT_VERSION_CODE}`);
    }
  });
}
