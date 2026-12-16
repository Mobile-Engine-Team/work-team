// 意见箱一键上报核心模块（端侧收集 → 暂存 → 打包 → 上传/落桌面）。
//
// 与渲染层交互约定（初步设计方案 §6.1 + 反馈上报弹窗）：
//   feedback:report:prepareStaging     建暂存目录（按 requestId，幂等清空重建）
//   feedback:report:addConversationLog 按会话分批写对话日志（每会话一个 JSON 文件）
//   feedback:report:submit             收集系统日志 + 暂存对话 → 打 ZIP → 上传/落桌面
//   feedback:report:cancel             取消进行中的上报
// 进度事件：mobilework:feedback-report:progress（preload onFeedbackReportProgress）。
//
// 可注入（DI）设计：路径/时钟/fetch/身份全部由 options 注入，本模块不 import
// electron，node --test 直跑（feedback-report.test.mjs）。

import { mkdir, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Blob as NodeBlob } from "node:buffer";
import { zipSync } from "fflate";
import { FormData as UndiciFormData, fetch as undiciFetch } from "undici";
import { normalizeFeedbackExceptionContext } from "@openwork/types/session-failure";
import { resolvePackageType } from "../update/package-type.mjs";

/** 单包体积上限（初步设计方案 §9.2 待确认项 2：暂按 200MB，联调后云端定稿）。 */
export const FEEDBACK_LOG_LIMIT_BYTES = 200 * 1024 * 1024;
/**
 * 采集期预算制（v1 方案已确认）：日志诊断价值集中在尾部，超限文件只保留尾部
 * 内容（manifest 标注 truncated），目录与全局按未压缩有效字节预算淘汰旧文件，
 * 使常规包稳定在几十 MB——200MB 是云端接收硬上限，不是端侧目标体积。
 */
/** 单文件只保留尾部的阈值（超过则截尾并丢弃切开的首行）。 */
export const FEEDBACK_LOG_FILE_TAIL_LIMIT_BYTES = 10 * 1024 * 1024;
/**
 * 递归收集的护栏（只作用于标了 `recursive` 的目录，当前是托管引擎日志根）：
 * 现实树只有 3~4 层（`<env>/<component>/...`），限深限数只为挡住病态目录，
 * 不参与预算——体量仍由单文件截尾与目录/总预算约束。
 */
export const FEEDBACK_LOG_RECURSIVE_DEPTH_LIMIT = 6;
export const FEEDBACK_LOG_RECURSIVE_FILE_LIMIT = 2000;
/** 单个日志目录的未压缩字节预算：超出按 mtime 从旧到新淘汰进 skipped。 */
export const FEEDBACK_LOG_DIR_BUDGET_BYTES = 60 * 1024 * 1024;
/** 日志文件（不含对话日志）全局未压缩预算：打包前按丢弃队列（router→engine→reporting→app，旧优先）裁剪。 */
export const FEEDBACK_LOG_TOTAL_BUDGET_BYTES = 150 * 1024 * 1024;
/** 对话日志（暂存目录会话文件）全局预算：超出按 mtime 从旧到新淘汰整个会话（用户勾选的关键内容，最后才动）。 */
export const FEEDBACK_CONVERSATIONS_BUDGET_BYTES = 40 * 1024 * 1024;
/** 暂存目录里的对话日志子目录名。 */
export const CONVERSATIONS_STAGING_DIR = "conversations";
/** ZIP 内对话记录目录（需求文档 4.1.2 结构 chat/；暂存目录名 conversations 仅是内部细节）。 */
export const ZIP_CHAT_DIR = "chat";
/** 图片暂存子目录（打包时映射为 ZIP 内 feedback/image/）。 */
export const FEEDBACK_IMAGES_STAGING_DIR = "image";

/** 权限决策暂存子目录（打包时合并为 ZIP 内 feedback/permission-decisions.json）。 */
export const PERMISSION_DECISIONS_STAGING_DIR = "permission";
/** 权限决策在 ZIP 内的路径（SRS v1.1 4.1.5：只有 L2/L3 进上报包）。 */
export const PERMISSION_DECISIONS_ZIP_PATH = "feedback/permission-decisions.json";
/** 单会话最多导出的权限决策条数（防御异常长会话撑大日志包）。 */
export const PERMISSION_DECISIONS_LIMIT = 500;
/** 异常现场片段的暂存子目录与 ZIP 内路径（SRS v1.1 4.2.6 BR-11）。 */
export const EXCEPTION_CONTEXT_STAGING_DIR = "exception";
export const EXCEPTION_CONTEXT_ZIP_PATH = "feedback/exception-context.json";
/** 意见内容在 ZIP 内的相对路径（需求文档 4.1.2：feedback/feedback.txt，始终写入）。 */
export const FEEDBACK_TEXT_ZIP_PATH = "feedback/feedback.txt";
/** 图片进入 ZIP 的目录前缀（需求文档 4.1.2：feedback/image/）。 */
export const FEEDBACK_IMAGES_ZIP_DIR = "feedback/image";
/** 单张图片上限（实现建议值；渲染层压缩后仍超限由主进程防御拒绝）。 */
export const FEEDBACK_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 图片张数上限（高保真：最多 6 张）。 */
export const FEEDBACK_IMAGE_LIMIT = 6;
/** manifest 文件名（ZIP 包内根目录）。 */
export const FEEDBACK_MANIFEST_NAME = "manifest.json";
/** 上传超时（挂死网络不能只等用户关弹窗；超时归 network_error，可原 requestId 重试）。 */
export const FEEDBACK_UPLOAD_TIMEOUT_MS = 60 * 1000;

/** ZIP 内运行日志分区前缀（需求文档 4.1.2 结构的一部分，只在这里定义一份）。 */
export const FEEDBACK_RUNTIME_LOG_PREFIXES = Object.freeze({
  app: "runtime/app-logs",
  reporting: "runtime/reporting-logs",
  engine: "runtime/engine-logs",
});

/**
 * 组装参与打包的运行日志目录（路径由调用方按各链路的 SSOT 推导，这里只定分区前缀与顺序）。
 *
 * 顺序即打包期总预算的丢弃优先级：`buildFeedbackZipBuffer` 的丢弃队列按 dirIndex 逆序
 * （数组越靠后越先丢，见 FEEDBACK_LOG_TOTAL_BUDGET_BYTES）。数据上报日志（report-trace.log
 * 及其轮转备份）体量小、是排查「该上报的没上报」的唯一观测面，故排在 engine/router 之前。
 *
 * `engineLogDirs` 是**目录列表**（由 {@link buildFeedbackEngineLogDirs} 装配）：一台机器上
 * 三种引擎布局各占一个目录——账号级托管引擎根（`<账号根>/engine-logs` 递归树）、共享
 * `<日志根>/engine`（登录态只收顶层，兜住不随账号分根的 MAF 送检日志）、旧 opencode
 * `<XDG_DATA_HOME>/opencode/log` 平铺——互不排除，升级过的机器上历史都值得带。
 * `recursive: true` 的目录按下钻收集（相对路径原样进 ZIP，如
 * `production/server/sdk/audit/approval--*.ndjson`）；默认只收顶层文件。
 *
 * 空路径（引擎未起/路由未就绪）跳过；目录缺失由收集期按空处理。
 * @param {{ appLogDir: string, reportingLogDir?: string, engineLogDirs?: Array<string | { dir: string, recursive?: boolean }> }} input
 * @returns {Array<{ absPath: string, zipPrefix: string, recursive?: boolean }>}
 */
export function buildFeedbackLogDirs(input) {
  const engineLogDirs = Array.isArray(input.engineLogDirs) ? input.engineLogDirs : [];
  const candidates = [
    { absPath: input.appLogDir, zipPrefix: FEEDBACK_RUNTIME_LOG_PREFIXES.app },
    { absPath: input.reportingLogDir, zipPrefix: FEEDBACK_RUNTIME_LOG_PREFIXES.reporting },
    ...engineLogDirs.map((entry) => ({
      absPath: typeof entry === "string" ? entry : entry?.dir,
      zipPrefix: FEEDBACK_RUNTIME_LOG_PREFIXES.engine,
      recursive: typeof entry === "object" && entry !== null && entry.recursive === true,
    })),
  ];
  return candidates.filter((entry) => typeof entry.absPath === "string" && entry.absPath.trim().length > 0);
}

/**
 * 参与打包的引擎日志目录：当前引擎布局与账号口径的唯一装配点。
 *
 * 顺序即打包期丢弃优先级（见 {@link buildFeedbackLogDirs}）：
 * 1. 账号级托管引擎根（`MOBILE_CODER_LOG_ROOT`，即 `<账号根>/engine-logs`）：登录态递归收，
 *    沙箱审批/审计记录（`production/server/sdk/audit/*.ndjson`）都在这棵树下；
 * 2. 共享引擎日志根（`<userData>/logs/engine`）：未登录时它就是托管引擎根，递归收；登录态
 *    引擎与审计已随账号根迁移，但这棵树顶层仍留着**不随账号分根**的 MAF 送检日志
 *    （`maf-engine.log`，`MAF_LOG_DIR` 的落点）与知识库日志，故只收顶层文件——不递归就不会
 *    把别的账号的审计子目录带进包；
 *
 * 空值跳过；目录缺失由收集期按空处理。调用方只负责按各链路 SSOT 推导出这些路径。
 *
 * @param {{ accountEngineLogDir?: string, sharedEngineLogDir?: string }} input
 * @returns {Array<{ dir: string, recursive?: boolean }>}
 */
export function buildFeedbackEngineLogDirs(input = {}) {
  const trim = (value) => (typeof value === "string" ? value.trim() : "");
  const accountEngineLogDir = trim(input.accountEngineLogDir);
  const sharedEngineLogDir = trim(input.sharedEngineLogDir);
  const dirs = [];
  if (accountEngineLogDir) {
    dirs.push({ dir: accountEngineLogDir, recursive: true });
    if (sharedEngineLogDir) dirs.push({ dir: sharedEngineLogDir });
  } else if (sharedEngineLogDir) {
    dirs.push({ dir: sharedEngineLogDir, recursive: true });
  }
  return dirs;
}

/** 上报链路的结构化错误（code 供渲染层分档提示：网络/5xx 可重试，其余提示后重置）。 */
export class FeedbackReportError extends Error {
  /**
   * @param {string} code 稳定错误码
   * @param {string} message 人读描述（中文，可直接展示）
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "FeedbackReportError";
    this.code = code;
  }
}

/**
 * 云端意见箱「所属系统」枚举（门户筛选下拉的取值，20261012 用户给定）：
 *   win-x64｜mac-ARM64｜linux-<arm64|amd64>-<deb|AppImage|rpm>
 * 拼写是门户自己的口径（win-x64、mac-ARM64 大写），与更新协议的 osPlatform/osArch
 * （Windows、amd64）不同，故不共用那两张映射；但「包型」这一事实复用更新链路的
 * 唯一推导（update/package-type.mjs：APPIMAGE 环境变量、dpkg/rpm 探测、联调覆盖变量）。
 */
export const REPORT_SYSTEM_NAMES = Object.freeze([
  "win-x64",
  "mac-ARM64",
  "linux-arm64-deb",
  "linux-arm64-AppImage",
  "linux-arm64-rpm",
  "linux-amd64-deb",
  "linux-amd64-AppImage",
  "linux-amd64-rpm",
]);

/** 平台在枚举里的固定取值：产品只发 Windows x64 与 macOS ARM64 这两个包。 */
const REPORT_SYSTEM_NAME_BY_PLATFORM = Object.freeze({
  win32: "win-x64",
  darwin: "mac-ARM64",
});

/**
 * 所属系统取值：Windows/macOS 取平台固定值；Linux 按 `linux-<架构>-<包型>` 拼，
 * 架构只认枚举里的 arm64/amd64，包型取更新链路的包型推导（含 dev 联调覆盖）。
 *
 * @param {string} [platform] process.platform
 * @param {string} [arch] process.arch
 * @param {{ env?: NodeJS.ProcessEnv, existsImpl?: (path: string) => boolean }} [options]
 * @returns {string} 枚举内取值；平台不在枚举覆盖范围内时返回空串（上报继续，门户该列
 *   留空——好过送枚举外的值让云端把整条意见拒掉）
 */
export function resolveReportSystemName(platform = process.platform, arch = process.arch, options = {}) {
  const fixed = REPORT_SYSTEM_NAME_BY_PLATFORM[platform];
  if (fixed) return fixed;
  if (platform !== "linux") return "";
  const archLabel = arch === "arm64" ? "arm64" : "amd64";
  const packageType = resolvePackageType("linux", {
    ...(options.env ? { env: options.env } : {}),
    ...(options.existsImpl ? { existsImpl: options.existsImpl } : {}),
  });
  return `linux-${archLabel}-${packageType}`;
}

/**
 * 日志 ZIP 文件名（SRS 门户详情页下载命名口径）。
 * @param {Date} [now] 可注入时钟（测试）
 * @returns {string} 形如 MobileWork-logs-20260929-161637.zip
 */
export function feedbackZipFileName(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `MobileWork-logs-${date}-${time}.zip`;
}

/**
 * 意见提交协议体（初步设计方案 6.1 的 feedback JSON 字段）。
 * versionType / versionPublishTime / versionPublisherName 端侧无权威来源
 * （方案 §7.4 要求客户端直送，但发版流水线尚未注入），初版按空串直送。
 * 三字段在发版流水线经 build-info.json 注入后接入 versionMeta。
 *
 * @param {{ requestId: string, content: string, feedbackType: string, systemName: string,
 *   productVersion: string, identity?: { userId: string, userName: string } | null,
 *   versionMeta?: { versionType?: string, versionPublishTime?: string, versionPublisherName?: string } | null }} input
 */
export function buildFeedbackSubmitPayload(input) {
  return {
    requestId: input.requestId,
    versionName: input.productVersion ?? "",
    versionType: input.versionMeta?.versionType ?? "",
    versionPublishTime: input.versionMeta?.versionPublishTime ?? "",
    versionPublisherName: input.versionMeta?.versionPublisherName ?? "",
    systemName: input.systemName,
    feedbackType: input.feedbackType,
    content: input.content,
    userId: input.identity?.userId ?? "",
    userName: input.identity?.userName ?? "",
  };
}

/**
 * 路径段安全化：非法字符替换为 `_`。
 * 纯点段（`.` / `..`）由白名单字符组成、替换后原样保留，会让 path.join 退到上级目录
 * ——调用方一律再用下面的断言确认结果仍在预期目录内。
 */
function safePathSegment(raw) {
  return String(raw ?? "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * 暂存目录路径（userData/feedback-report/<requestId>/）。
 * requestId 来自渲染层，是 IPC 信任边界上的输入：除字符替换外，还必须落在
 * feedback-report 下一层（`prepareFeedbackStagingDir` 第一步就递归删这个目录，
 * 放行 `..` 会删掉整个 userData）。
 */
export function feedbackStagingDirPath(userDataDir, requestId) {
  const safe = safePathSegment(requestId);
  if (!safe) throw new FeedbackReportError("invalid_request_id", "requestId 不能为空");
  if (/^\.+$/.test(safe)) throw new FeedbackReportError("invalid_request_id", "requestId 不合法");
  const root = path.join(userDataDir, "feedback-report");
  const dir = path.join(root, safe);
  if (path.dirname(dir) !== root) {
    throw new FeedbackReportError("invalid_request_id", "requestId 不合法");
  }
  return dir;
}

/** 建暂存目录（幂等；重复 prepare 清空旧内容，保证重试从干净状态开始）。 */
export async function prepareFeedbackStagingDir({ userDataDir, requestId }) {
  const dir = feedbackStagingDirPath(userDataDir, requestId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, CONVERSATIONS_STAGING_DIR), { recursive: true });
  await mkdir(path.join(dir, FEEDBACK_IMAGES_STAGING_DIR), { recursive: true });
  // 顺带清扫历史残留（进程 kill/崩溃时 finally 清理不保证执行）。
  await sweepStaleFeedbackStagingDirs(userDataDir).catch(() => undefined);
  return { stagingDir: dir };
}

/**
 * 清扫陈旧暂存目录（mtime 超过 maxAgeMs 的 feedback-report/<requestId>/）。
 * 正常提交/取消在 finally 清理；这是 kill/崩溃残留的兜底，失败静默。
 *
 * @param {string} userDataDir
 * @param {{ maxAgeMs?: number, now?: number }} [options]
 * @returns {Promise<number>} 清除的目录数
 */
export async function sweepStaleFeedbackStagingDirs(userDataDir, options = {}) {
  const root = path.join(userDataDir, "feedback-report");
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return 0; // 根目录不存在 → 无残留
  }
  const maxAgeMs = options.maxAgeMs ?? 24 * 60 * 60 * 1000;
  const now = options.now ?? Date.now();
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      const info = await stat(dir);
      if (now - info.mtimeMs > maxAgeMs) {
        await rm(dir, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      // 单个目录 stat/rm 失败不影响其余
    }
  }
  return removed;
}

/**
 * 把一个会话的脱敏对话日志写进暂存目录（渲染层按会话分批投递，每会话一个文件）。
 * @param {{ stagingDir: string, sessionId: string, content: string }} input
 */
export async function writeFeedbackConversationLog(input) {
  const safe = safePathSegment(input?.sessionId);
  if (!safe) throw new FeedbackReportError("invalid_session_id", "sessionId 不能为空");
  if (/^\.+$/.test(safe)) throw new FeedbackReportError("invalid_session_id", "sessionId 不合法");
  const dir = path.join(input.stagingDir, CONVERSATIONS_STAGING_DIR);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${safe}.json`);
  await writeFile(filePath, String(input.content ?? ""), "utf8");
  return { filePath };
}

/**
 * 把一个会话的权限决策写进暂存目录（SRS v1.1 4.1.5：L0/L1 不进上报包）。
 *
 * 渲染层已按等级过滤，主进程再兜一层 —— 这段代码是「不把低风险操作带进日志包」的
 * 最后一道闸门，不能只信调用方。
 * @param {{ stagingDir: string, sessionId: string, decisions: unknown[], mode?: unknown, modeChangedAt?: unknown }} input
 */
export async function writeFeedbackPermissionDecisions(input) {
  const safe = safePathSegment(input?.sessionId);
  if (!safe) throw new FeedbackReportError("invalid_session_id", "sessionId 不能为空");
  if (/^\.+$/.test(safe)) throw new FeedbackReportError("invalid_session_id", "sessionId 不合法");
  const items = (Array.isArray(input?.decisions) ? input.decisions : []).filter(
    (item) =>
      item &&
      typeof item === "object" &&
      "level" in item &&
      (item.level === "L2" || item.level === "L3"),
  );
  if (items.length === 0) return { filePath: null };
  const dir = path.join(input.stagingDir, PERMISSION_DECISIONS_STAGING_DIR);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${safe}.json`);
  // 档位与开启时间（SRS 4.1.7 t:12）：只接受两个取值，其余按默认档，防止坏数据进包。
  const mode = input?.mode === "full" ? "full" : "default";
  const modeChangedAt =
    typeof input?.modeChangedAt === "number" && Number.isFinite(input.modeChangedAt)
      ? input.modeChangedAt
      : null;
  await writeFile(
    filePath,
    JSON.stringify(
      {
        sessionId: input.sessionId,
        mode,
        modeChangedAt,
        items: items.slice(-PERMISSION_DECISIONS_LIMIT),
      },
      null,
      2,
    ),
    "utf8",
  );
  return { filePath };
}

/**
 * 把异常现场片段写进暂存目录（打包时收进 feedback/exception-context.json）。
 *
 * 渲染层只投递卡片上的结构化事实；这里是「不让未校验内容进包」的最后一道闸门
 * （SRS v1.1 4.2.6 BR-12）：字段不合法直接拒绝，调用方据此终止本次上报。
 * @param {{ stagingDir: string, context: unknown }} input
 */
export async function writeFeedbackExceptionContext(input) {
  const normalized = normalizeFeedbackExceptionContext(input?.context);
  if (!normalized) {
    throw new FeedbackReportError(
      "invalid_exception_context",
      "异常现场片段字段不合法，已终止本次上报",
    );
  }
  const dir = path.join(input.stagingDir, EXCEPTION_CONTEXT_STAGING_DIR);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, "context.json");
  await writeFile(filePath, JSON.stringify(normalized, null, 2), "utf8");
  return { filePath };
}

/**
 * 把一张上报图片写进暂存目录（渲染层压缩后逐张投递；打包时收进 feedback/image/）。
 * 防御：文件名安全化（拒绝 `..`/`.` 这类纯点段，避免写到 image 目录之外）、
 * 空内容/超单张上限/超张数上限拒绝。
 * @param {{ stagingDir: string, name: string, bytes: Uint8Array | ArrayBuffer }} input
 */
export async function writeFeedbackImage(input) {
  const name = safePathSegment(input?.name);
  if (!name) throw new FeedbackReportError("invalid_image_name", "图片文件名不能为空");
  if (/^\.+$/.test(name)) throw new FeedbackReportError("invalid_image_name", "图片文件名不合法");
  const bytes =
    input?.bytes instanceof Uint8Array
      ? input.bytes
      : input?.bytes instanceof ArrayBuffer
        ? new Uint8Array(input.bytes)
        : new Uint8Array(0);
  if (bytes.byteLength === 0) throw new FeedbackReportError("invalid_image", "图片内容为空");
  if (bytes.byteLength > FEEDBACK_IMAGE_MAX_BYTES) {
    throw new FeedbackReportError(
      "image_too_large",
      `单张图片超过 ${Math.floor(FEEDBACK_IMAGE_MAX_BYTES / 1024 / 1024)}MB 上限`,
    );
  }
  const dir = path.join(input.stagingDir, FEEDBACK_IMAGES_STAGING_DIR);
  await mkdir(dir, { recursive: true });
  const existing = await readdir(dir).catch(() => []);
  if (existing.length >= FEEDBACK_IMAGE_LIMIT) {
    throw new FeedbackReportError("too_many_images", `最多支持 ${FEEDBACK_IMAGE_LIMIT} 张图片`);
  }
  const filePath = path.join(dir, name);
  await writeFile(filePath, bytes);
  return { filePath };
}

/** 清空暂存目录（终态清理：成功/失败都清，重试由渲染层重新 prepare + 投递）。 */
export async function clearFeedbackStagingDir(stagingDir) {
  if (!stagingDir) return;
  await rm(stagingDir, { recursive: true, force: true });
}

/**
 * 列出一个日志目录内的文件：默认只列顶层；`recursive` 时按层下钻并保留相对路径
 * （ZIP 内用 `/` 分隔）。符号链接一律跳过（Dirent 不跟随，避免走出日志根），
 * 深度与文件数按 FEEDBACK_LOG_RECURSIVE_* 护栏截断（截断只影响收集范围，不报错）。
 *
 * @param {string} absPath
 * @param {boolean} recursive
 * @returns {Promise<Array<{ absPath: string, relPath: string }>>}
 */
async function listLogFiles(absPath, recursive) {
  if (!recursive) {
    const entries = await readdir(absPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => ({ absPath: path.join(absPath, entry.name), relPath: entry.name }));
  }
  const found = [];
  const queue = [{ dir: absPath, rel: "", depth: 0 }];
  while (queue.length > 0 && found.length < FEEDBACK_LOG_RECURSIVE_FILE_LIMIT) {
    const current = queue.shift();
    let entries = [];
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue; // 子目录在扫描间隙消失/不可读：跳过，不影响其余文件
    }
    for (const entry of entries) {
      const relPath = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isFile()) {
        found.push({ absPath: path.join(current.dir, entry.name), relPath });
        if (found.length >= FEEDBACK_LOG_RECURSIVE_FILE_LIMIT) break;
      } else if (entry.isDirectory() && current.depth < FEEDBACK_LOG_RECURSIVE_DEPTH_LIMIT) {
        queue.push({ dir: path.join(current.dir, entry.name), rel: relPath, depth: current.depth + 1 });
      }
    }
  }
  return found;
}

/**
 * 收集参与打包的日志文件（采集期预算制）。目录缺失按空处理（上报链路不因目录
 * 不存在而中断）；单文件 stat 失败跳过并计入 skipped，不阻塞整包。
 *
 * 预算裁剪按「有效字节」计算——超过尾部阈值的文件按阈值计（读取阶段截尾）：
 * - 日志目录：每目录预算内保留，按 mtime 从旧到新淘汰（reason=dir_budget_exceeded）；
 * - 对话日志：全局预算内保留，按 mtime 从旧到新淘汰整个会话
 *   （reason=conversation_budget_exceeded）。
 *
 * @param {{ logDirs?: Array<{ absPath: string, zipPrefix: string, recursive?: boolean }>, stagingDir?: string | null,
 *   fileTailLimitBytes?: number, logDirBudgetBytes?: number, conversationsBudgetBytes?: number }} options
 * @returns {Promise<{ files: Array<{ absPath: string, zipName: string, byteLength: number,
 *   effectiveBytes: number, truncated: boolean, mtimeMs: number, kind: "log" | "conversation", dirIndex: number }>,
 *   skipped: Array<{ path: string, reason: string }>}>}
 */
export async function collectFeedbackLogFiles(options = {}) {
  const fileTailLimitBytes = options.fileTailLimitBytes ?? FEEDBACK_LOG_FILE_TAIL_LIMIT_BYTES;
  const logDirBudgetBytes = options.logDirBudgetBytes ?? FEEDBACK_LOG_DIR_BUDGET_BYTES;
  const conversationsBudgetBytes = options.conversationsBudgetBytes ?? FEEDBACK_CONVERSATIONS_BUDGET_BYTES;
  /** @type {Array<{ absPath: string, zipName: string, kind: "log" | "conversation", dirIndex: number }>} */
  const files = [];
  const skipped = [];
  const logDirs = options.logDirs ?? [];
  for (let dirIndex = 0; dirIndex < logDirs.length; dirIndex += 1) {
    const dir = logDirs[dirIndex];
    let listed = [];
    try {
      listed = await listLogFiles(dir.absPath, dir.recursive === true);
    } catch {
      continue; // 目录缺失/不可读 → 跳过该目录
    }
    for (const entry of listed) {
      files.push({
        absPath: entry.absPath,
        zipName: `${dir.zipPrefix}/${entry.relPath}`,
        kind: "log",
        dirIndex,
      });
    }
  }
  if (options.stagingDir) {
    const convDir = path.join(options.stagingDir, CONVERSATIONS_STAGING_DIR);
    let entries = [];
    try {
      entries = await readdir(convDir, { withFileTypes: true });
    } catch {
      // 无对话日志（未勾选或拉取失败）→ 空处理
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      files.push({
        absPath: path.join(convDir, entry.name),
        zipName: `${ZIP_CHAT_DIR}/${entry.name}`,
        kind: "conversation",
        dirIndex: -1,
      });
    }
  }
  const accepted = [];
  for (const file of files) {
    try {
      const info = await stat(file.absPath);
      // 对话日志是结构化 JSON，不做尾部截断（截尾会破坏 JSON 结构）；超出
      // 会话预算的超大文件由 pruneToBudget 整体淘汰。
      const truncated = file.kind === "log" && info.size > fileTailLimitBytes;
      accepted.push({
        ...file,
        byteLength: info.size,
        effectiveBytes: truncated ? fileTailLimitBytes : info.size,
        truncated,
        mtimeMs: info.mtimeMs,
      });
    } catch {
      skipped.push({ path: file.zipName, reason: "stat_failed" });
    }
  }
  pruneToBudget(accepted, skipped, (file) => file.kind === "log", logDirBudgetBytes, "dir_budget_exceeded", dirBudgetKey);
  pruneToBudget(
    accepted,
    skipped,
    (file) => file.kind === "conversation",
    conversationsBudgetBytes,
    "conversation_budget_exceeded",
    () => 0,
  );
  return { files: accepted, skipped };
}

/** 目录预算按 logDirs 序号分组淘汰。 */
function dirBudgetKey(file) {
  return file.dirIndex;
}

/**
 * 按预算淘汰文件：按分组键分组，组内 mtime 从旧到新逐个淘汰直到组内有效字节之
 * 和不超过预算。淘汰项移入 skipped。files 数组原地修改。
 */
function pruneToBudget(files, skipped, belongsTo, budgetBytes, reason, groupKey) {
  const members = files.filter(belongsTo);
  if (members.length === 0) return;
  const groups = new Map();
  for (const file of members) {
    const key = groupKey(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  for (const group of groups.values()) {
    let total = 0;
    for (const file of group) total += file.effectiveBytes;
    if (total <= budgetBytes) continue;
    // mtime 从旧到新淘汰；同 mtime 按文件名保证确定性
    const ordered = [...group].sort((a, b) => a.mtimeMs - b.mtimeMs || (a.zipName < b.zipName ? -1 : 1));
    for (const file of ordered) {
      if (total <= budgetBytes) break;
      total -= file.effectiveBytes;
      files.splice(files.indexOf(file), 1);
      skipped.push({ path: file.zipName, reason });
    }
  }
}

/**
 * 读取单个收集文件的字节内容。truncated 文件只读尾部（诊断价值集中的最新日志），
 * 并丢弃被切开的首行（从截断点向后找第一个换行符，避免半行/半字节 UTF-8）。
 *
 * @param {{ absPath: string, truncated: boolean, byteLength: number, effectiveBytes: number }} file
 * @returns {Promise<{ content: Uint8Array, truncated: boolean }>}
 */
export async function readFeedbackLogContent(file) {
  if (!file.truncated) {
    return { content: new Uint8Array(await readFile(file.absPath)), truncated: false };
  }
  const handle = await open(file.absPath, "r");
  try {
    const start = file.byteLength - file.effectiveBytes;
    const length = file.byteLength - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const newline = buffer.indexOf(0x0a);
    const content = newline >= 0 ? buffer.subarray(newline + 1) : buffer;
    return { content, truncated: true };
  } finally {
    await handle.close();
  }
}

/** 读取暂存目录里的权限决策，合并成一个会话数组（无文件时返回空）。 */
export async function collectFeedbackPermissionDecisions(stagingDir) {
  if (!stagingDir) return [];
  const dir = path.join(stagingDir, PERMISSION_DECISIONS_STAGING_DIR);
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const sessions = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, entry.name), "utf8"));
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) sessions.push(parsed);
    } catch {
      // 损坏的单会话片段不该拖垮整个日志包：跳过，其余照常打包。
    }
  }
  return sessions;
}

/**
 * 读取暂存目录里的异常现场片段。没有文件返回 null（普通意见反馈）；
 * 文件存在但解析/校验不通过时抛错，终止整次上报（SRS v1.1 4.2.6 BR-12）。
 */
export async function readFeedbackExceptionContext(stagingDir) {
  if (!stagingDir) return null;
  const filePath = path.join(stagingDir, EXCEPTION_CONTEXT_STAGING_DIR, "context.json");
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    // 只有「没有片段」才算普通反馈；文件在但读不出来（权限、目录占位等）说明
    // 现场片段不可信，按 BR-12 终止上报，不能静默丢现场继续传。
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw new FeedbackReportError("invalid_exception_context", "异常现场片段无法读取，已终止本次上报");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new FeedbackReportError("invalid_exception_context", "异常现场片段无法解析，已终止本次上报");
  }
  const normalized = normalizeFeedbackExceptionContext(parsed);
  if (!normalized) {
    throw new FeedbackReportError("invalid_exception_context", "异常现场片段字段不合法，已终止本次上报");
  }
  return normalized;
}

/** manifest（ZIP 包内根目录元信息）。只含排障必需字段，不写用户内容。 */
export function buildFeedbackManifest(input) {
  return {
    schema: "mobilework-feedback-report/v1",
    requestId: input.requestId,
    collectedAt: (input.now ?? new Date()).toISOString(),
    app: { productVersion: input.productVersion, systemName: input.systemName, feedbackType: input.feedbackType },
    files: input.files.map((f) => {
      const item = { path: f.zipName, bytes: f.byteLength };
      if (f.truncated) item.truncated = true;
      return item;
    }),
    skipped: input.skipped.map((s) => ({ path: s.path, reason: s.reason })),
  };
}

/**
 * 收集暂存目录里的上报图片（最多 FEEDBACK_IMAGE_LIMIT 张；不进日志预算——图片是
 * 用户主动选择的内容，不参与预算淘汰）。
 * @param {string | null} stagingDir
 * @returns {Promise<Array<{ absPath: string, zipName: string }>>}
 */
async function collectFeedbackImages(stagingDir) {
  if (!stagingDir) return [];
  const dir = path.join(stagingDir, FEEDBACK_IMAGES_STAGING_DIR);
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return []; // 目录缺失 → 无图片
  }
  return entries
    .filter((entry) => entry.isFile())
    .slice(0, FEEDBACK_IMAGE_LIMIT)
    .map((entry) => ({
      absPath: path.join(dir, entry.name),
      zipName: `${FEEDBACK_IMAGES_ZIP_DIR}/${entry.name}`,
    }));
}

/**
 * 打包意见箱日志 ZIP（两层预算制）：采集期目录/会话预算（collectFeedbackLogFiles）
 * → 读取内容（tail 截尾在此发生）→ 打包期日志总预算降级（丢弃队列：目录逆序
 * router→engine→app，同目录 mtime 旧优先）→ fflate zipSync level 6 → 压缩后体积
 * 防御校验。所有淘汰都记入 manifest.skipped，管理员可感知「日志不完整及原因」。
 *
 * ZIP 结构按需求文档 4.1.2 对齐：runtime/<日志目录>/、chat/<会话>.json、
 * feedback/feedback.txt（意见内容，始终写入）、feedback/image/（最多 6 张）。
 *
 * 注意 zipSync 是同步压缩，大包会短暂阻塞主进程事件循环——v1 接受（预算制下
 * 常规包只有几十 MB），后续可换 fflate 异步 zip。
 *
 * @param {{ requestId: string, logDirs: Array<{ absPath: string, zipPrefix: string }>,
 *   stagingDir: string | null, includeConversations?: boolean, productVersion: string, systemName: string, feedbackType: string,
 *   content?: string, now?: Date, fileTailLimitBytes?: number, logDirBudgetBytes?: number,
 *   logTotalBudgetBytes?: number, conversationsBudgetBytes?: number, zipLimitBytes?: number }} input
 * @returns {Promise<{ buffer: Uint8Array, fileName: string, byteLength: number, manifest: object }>}
 */
export async function buildFeedbackZipBuffer(input) {
  const collected = await collectFeedbackLogFiles({
    logDirs: input.logDirs,
    // 只有对话日志受 includeConversations 门禁；图片是用户主动选择的内容，与
    // 日志勾选无关，始终从暂存目录收（stagingDir 本身就是暂存根）。
    stagingDir: input.includeConversations === false ? null : input.stagingDir,
    fileTailLimitBytes: input.fileTailLimitBytes,
    logDirBudgetBytes: input.logDirBudgetBytes,
    conversationsBudgetBytes: input.conversationsBudgetBytes,
  });
  const skipped = [...collected.skipped];
  const contents = new Map();
  for (const file of collected.files) {
    try {
      const { content } = await readFeedbackLogContent(file);
      contents.set(file.zipName, content);
    } catch {
      // 收集阶段已计入 stat_failed；这里是读取/截尾失败，兜底跳过不阻塞整包
      skipped.push({ path: file.zipName, reason: "read_failed" });
    }
  }
  const logTotalBudgetBytes = input.logTotalBudgetBytes ?? FEEDBACK_LOG_TOTAL_BUDGET_BYTES;
  const logFiles = collected.files.filter((f) => f.kind === "log" && contents.has(f.zipName));
  let logTotal = 0;
  for (const file of logFiles) logTotal += contents.get(file.zipName).byteLength;
  if (logTotal > logTotalBudgetBytes) {
    // 丢弃队列：目录逆序（logDirs 末尾的 engine-logs 最先丢），同目录 mtime 旧优先
    const dropQueue = [...logFiles].sort(
      (a, b) => b.dirIndex - a.dirIndex || a.mtimeMs - b.mtimeMs || (a.zipName < b.zipName ? -1 : 1),
    );
    let remaining = logTotal;
    for (const file of dropQueue) {
      if (remaining <= logTotalBudgetBytes) break;
      remaining -= contents.get(file.zipName).byteLength;
      contents.delete(file.zipName);
      skipped.push({ path: file.zipName, reason: "pack_budget_exceeded" });
    }
  }
  const imageFiles = await collectFeedbackImages(input.stagingDir);
  const keptImagePaths = [];
  for (const image of imageFiles) {
    try {
      contents.set(image.zipName, new Uint8Array(await readFile(image.absPath)));
      keptImagePaths.push(image.zipName);
    } catch {
      skipped.push({ path: image.zipName, reason: "read_failed" });
    }
  }
  // 权限决策（只含 L2/L3）：SRS v1.1 4.1.5，随包携带以便定位高风险授权现场。
  const permissionDecisions = await collectFeedbackPermissionDecisions(input.stagingDir);
  const permissionBytes =
    permissionDecisions.length > 0
      ? new TextEncoder().encode(JSON.stringify({ sessions: permissionDecisions }, null, 2))
      : null;
  if (permissionBytes) contents.set(PERMISSION_DECISIONS_ZIP_PATH, permissionBytes);
  // 异常现场片段（SRS v1.1 4.2.6 BR-11）：没有卡片异常时为 null；存在但不合法则
  // 这里抛错终止整次上报（BR-12），不会带着半截现场进包。
  const exceptionContext = await readFeedbackExceptionContext(input.stagingDir);
  const exceptionBytes = exceptionContext
    ? new TextEncoder().encode(JSON.stringify(exceptionContext, null, 2))
    : null;
  if (exceptionBytes) contents.set(EXCEPTION_CONTEXT_ZIP_PATH, exceptionBytes);
  // 意见内容始终写入 feedback/feedback.txt（含未勾选上传日志的最小 ZIP 场景）。
  const feedbackText = new TextEncoder().encode(String(input.content ?? ""));
  contents.set(FEEDBACK_TEXT_ZIP_PATH, feedbackText);
  const kept = collected.files.filter((f) => contents.has(f.zipName));
  const manifest = buildFeedbackManifest({
    requestId: input.requestId,
    productVersion: input.productVersion,
    systemName: input.systemName,
    feedbackType: input.feedbackType,
    files: [
      ...kept.map((f) => ({ zipName: f.zipName, byteLength: contents.get(f.zipName).byteLength, truncated: f.truncated })),
      ...keptImagePaths.map((zipName) => ({ zipName, byteLength: contents.get(zipName).byteLength, truncated: false })),
      ...(permissionBytes
        ? [{ zipName: PERMISSION_DECISIONS_ZIP_PATH, byteLength: permissionBytes.byteLength, truncated: false }]
        : []),
      ...(exceptionBytes
        ? [{ zipName: EXCEPTION_CONTEXT_ZIP_PATH, byteLength: exceptionBytes.byteLength, truncated: false }]
        : []),
      { zipName: FEEDBACK_TEXT_ZIP_PATH, byteLength: feedbackText.byteLength, truncated: false },
    ],
    skipped,
    now: input.now,
  });
  const entries = { [FEEDBACK_MANIFEST_NAME]: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) };
  for (const [zipName, bytes] of contents) {
    entries[zipName] = bytes;
  }
  const buffer = zipSync(entries, { level: 6 });
  const zipLimitBytes = input.zipLimitBytes ?? FEEDBACK_LOG_LIMIT_BYTES;
  if (buffer.byteLength > zipLimitBytes) {
    throw new FeedbackReportError(
      "too_large",
      `日志包压缩后仍超过 200MB 上限（约 ${Math.ceil(buffer.byteLength / 1024 / 1024)}MB），请减少勾选的历史对话后重试`,
    );
  }
  return { buffer, fileName: feedbackZipFileName(input.now), byteLength: buffer.byteLength, manifest };
}

/** 「打包到桌面」落盘（mode=desktop）。desktopDir 由主进程取（systemHomeDir 派生）。 */
export async function saveFeedbackZipToDesktop({ buffer, fileName, desktopDir }) {
  if (!desktopDir) throw new FeedbackReportError("desktop_unavailable", "桌面目录不可用");
  // 用户可能删除过桌面目录（Linux 无 xdg-user-dirs 的机器也不预置）：先兜底建目录，
  // 避免 writeFile 直接 ENOENT。
  await mkdir(desktopDir, { recursive: true });
  const target = path.join(desktopDir, fileName);
  await writeFile(target, buffer);
  return target;
}

/**
 * 上传日志 ZIP 到云端意见提交接口（multipart/form-data：feedback JSON + file，
 * 初步设计方案 6.1）。409 视为 requestId 已提交（幂等成功）；4xx（非 409）按
 * 参数类错误处理（不重试）；5xx/网络错误抛可重试类错误，渲染层复用同一
 * requestId 重试（服务端按 requestId 幂等去重）。
 *
 * @param {{ submitUrl: string | null, buffer: Uint8Array, fileName: string,
 *   feedback: object, authorization: string | null, signal?: AbortSignal,
 *   timeoutMs?: number, fetchImpl?: typeof undiciFetch }} input
 * @returns {Promise<{ feedbackId: number | string | null }>}
 */
export async function uploadFeedbackZip(input) {
  if (!input.submitUrl) {
    throw new FeedbackReportError("not_configured", "意见提交接口未配置（缺少网关地址）");
  }
  const form = new UndiciFormData();
  // feedback part 必须显式 application/json：undici 对字符串 part 默认发
  // application/octet-stream，云端按 part 类型反序列化会拒 415（20261009 联调实证）。
  form.append("feedback", new NodeBlob([JSON.stringify(input.feedback)], { type: "application/json" }));
  form.append("file", new NodeBlob([input.buffer]), input.fileName);
  const headers = /** @type {Record<string, string>} */ ({});
  if (input.authorization) headers.authorization = input.authorization;
  // 上传挂死时不能只靠用户关弹窗：加超时，超时按可重试的网络故障处理。
  const timeoutMs = input.timeoutMs ?? FEEDBACK_UPLOAD_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
  let response;
  try {
    response = await (input.fetchImpl ?? undiciFetch)(input.submitUrl, {
      method: "POST",
      headers,
      body: form,
      signal,
    });
  } catch (error) {
    if (input.signal?.aborted) throw new FeedbackReportError("cancelled", "上报已取消");
    if (timeoutSignal.aborted) {
      throw new FeedbackReportError("network_error", `意见提交超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw new FeedbackReportError("network_error", `意见提交请求失败：${error?.message ?? String(error)}`);
  }
  if (response.status === 409) {
    // 幂等：requestId 已提交过（如上次超时但服务端已落库），按成功处理。
    return { feedbackId: null };
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new FeedbackReportError(
      response.status >= 500 ? "server_error" : "request_rejected",
      `意见提交被拒绝（HTTP ${response.status}）`,
      { cause: body.slice(0, 500) },
    );
  }
  try {
    return { feedbackId: extractFeedbackId(await response.json()) };
  } catch {
    // 2xx 但响应体不是 JSON：仍按成功（HTTP 语义化接口可能返回空体），但留一条
    // 排查线索——数据上报链路上出现过「HTTP 200 + 业务码失败被当成功」的先例。
    console.warn("[feedback-report] 提交响应不是 JSON，按 HTTP 成功处理（无 feedbackId）");
    return { feedbackId: null };
  }
}

/**
 * 从提交接口响应体提取 feedbackId（兼容裸 envelope 与 {data:{...}} 包装）。
 * @param {unknown} data
 * @returns {number | string | null}
 */
export function extractFeedbackId(data) {
  if (!data || typeof data !== "object") return null;
  const record = /** @type {{ feedbackId?: unknown, data?: { feedbackId?: unknown } }} */ (data);
  if (typeof record.feedbackId === "number" || typeof record.feedbackId === "string") {
    return record.feedbackId;
  }
  const nested = record.data?.feedbackId;
  if (typeof nested === "number" || typeof nested === "string") return nested;
  return null;
}

const activeReports = new Map(); // requestId → AbortController

/**
 * 提交意见箱日志上报（一键上报编排：收集 → 打包 → 落桌面/上传）。
 * 意见类型口径：勾选了任一日志类型 → LOG，否则 PROBLEM（初步设计方案 §1 枚举）。
 * includeRuntimeLogs / includeConversationLogs 只决定日志内容；意见文本与用户选的
 * 图片始终打包（图片与日志勾选无关）。
 *
 * @param {{ requestId: string, mode: "upload" | "desktop", content: string,
 *   includeRuntimeLogs: boolean, includeConversationLogs: boolean,
 *   feedbackType?: "PROBLEM" | "LOG",
 *   userDataDir: string, desktopDir?: string | null,
 *   logDirs?: Array<{ absPath: string, zipPrefix: string }>,
 *   productVersion: string, systemName: string,
 *   identity?: { userId: string, userName: string } | null, authorization?: string | null,
 *   submitUrl?: string | null, fetchImpl?: typeof undiciFetch,
 *   onProgress?: (phase: "collecting" | "packing" | "uploading") => void,
 *   now?: Date }} options
 * @returns {Promise<{ ok: true, mode: "upload" | "desktop", fileName: string,
 *   feedbackId?: number | string | null, savedPath?: string }>}
 */
export async function submitFeedbackReport(options) {
  const requestId = String(options?.requestId ?? "").trim();
  if (!requestId) throw new FeedbackReportError("invalid_request_id", "requestId 不能为空");
  if (activeReports.has(requestId)) throw new FeedbackReportError("already_running", "该请求已在上报中");
  const controller = new AbortController();
  activeReports.set(requestId, controller);
  const stagingDir = feedbackStagingDirPath(options.userDataDir, requestId);
  const onProgress = options.onProgress ?? (() => undefined);
  const throwIfAborted = () => {
    if (controller.signal.aborted) throw new FeedbackReportError("cancelled", "上报已取消");
  };
  try {
    // feedbackType：调用方可显式指定（任务级意见上报固定 PROBLEM）；未指定时按
    // 设置页口径派生（勾选任一日志类型 → LOG，否则 PROBLEM）。
    const feedbackType =
      options.feedbackType === "LOG" || options.feedbackType === "PROBLEM"
        ? options.feedbackType
        : options.includeRuntimeLogs || options.includeConversationLogs
          ? "LOG"
          : "PROBLEM";
    throwIfAborted();
    onProgress("collecting");
    const zip = await buildFeedbackZipBuffer({
      requestId,
      logDirs: options.includeRuntimeLogs ? (options.logDirs ?? []) : [],
      // 暂存目录始终参与打包（图片在里面）；只有对话日志受勾选门禁。
      stagingDir,
      includeConversations: options.includeConversationLogs === true,
      productVersion: options.productVersion,
      systemName: options.systemName,
      feedbackType,
      content: String(options.content ?? ""),
      now: options.now,
    });
    throwIfAborted();
    onProgress("packing");
    if (options.mode === "desktop") {
      const savedPath = await saveFeedbackZipToDesktop({
        buffer: zip.buffer,
        fileName: zip.fileName,
        desktopDir: options.desktopDir,
      });
      return { ok: true, mode: "desktop", fileName: zip.fileName, savedPath };
    }
    onProgress("uploading");
    const feedback = buildFeedbackSubmitPayload({
      requestId,
      content: options.content,
      feedbackType,
      systemName: options.systemName,
      productVersion: options.productVersion,
      identity: options.identity ?? null,
    });
    const result = await uploadFeedbackZip({
      submitUrl: options.submitUrl ?? null,
      buffer: zip.buffer,
      fileName: zip.fileName,
      feedback,
      authorization: options.authorization ?? null,
      signal: controller.signal,
      fetchImpl: options.fetchImpl,
    });
    return { ok: true, mode: "upload", fileName: zip.fileName, feedbackId: result.feedbackId };
  } finally {
    activeReports.delete(requestId);
    // 终态清理：暂存目录成功/失败都清，重试由渲染层重新 prepare + 投递。
    await clearFeedbackStagingDir(stagingDir).catch(() => undefined);
  }
}

/** 取消进行中的上报（幂等；未在跑返回 false）。 */
export function cancelFeedbackReport(requestId) {
  const controller = activeReports.get(String(requestId ?? "").trim());
  if (!controller) return false;
  controller.abort();
  return true;
}
