/**
 * 数据上报的桌面主进程落盘 IO（tmp+rename 原子写）。
 *
 * 三条链路共用这里的 helper 与路径推导（IPC 契约如下）：
 * - report:abort-mark —— 用户停止路径在 session.abort 之前写中止标记
 *   `abort-marks/<sessionId>.json`（{ reason: "stop", at: <ms> }）；
 * - report:abort-mark-read —— 渲染层读同一份标记，据此把该轮状态判成
 *   「执行停止」而非「执行超时」（判据与上报插件同源：@openwork/types/reporting
 *   的 parseAbortMark）；
 * - report:maf-intercept —— 渲染层组装好的拦截轮 EventItem 落
 *   `outbox/<工作区slug>/evt_<msgId>.json`，由清扫统一上报。
 *
 * 路径根用 @openwork/mobilework-paths 的 pluginReportingRoot / workspaceSlug
 * 与插件同源，禁止再写第二份推导。
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  pluginReportingRoot,
  resolveReportingIdentity,
  workspaceSlug,
} from "@openwork/mobilework-paths";
import {
  REPORT_APP_TYPE,
  REPORT_DEFAULT_BUSINESS_UNIT_CODE,
  REPORT_PLATFORM_CODE,
  REPORT_PLACEHOLDER,
  reportOsSystemFromPlatform,
} from "@openwork/types/reporting";
import { loadDemoEnvFile } from "../demo-env.mjs";

/** 引擎消息 id / 会话 id 都是安全字符，仍做一次文件名消毒防未知形态。 */
function sanitizeFileName(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * 上报总开关（主进程写盘门控）：主进程两条 IPC 写盘（拦截轮/中止标记）
 * 在开关关闭时必须 no-op——排水（清扫定时器）与 OUTBOX_MAX 裁剪都只在插件
 * 内，关着开关写盘会「只进不出」。
 *
 * 取值与引擎 env 组装同源：process.env（引擎 layering 里最后展开、优先级最
 * 高）→ 应用 env 文件（.env.uat/.env.prod，demo-env 读取，打包即包内
 * .env.demo.local）→ 关。解析口径与插件 loadReportingConfig 一致
 * （trim + 小写 === "true"）。运行时用户变量存储（env.json）不承载该开关，
 * 配在那里主进程读不到——按关处理（fail-closed：宁可不写盘也不泄漏）。
 *
 * env 文件读盘缓存 5s——无参热路径（model-proxy 每次转发 build+
 * finish 各一次）避免每请求同步 readFileSync 阻塞 event loop。显式传参
 * （测试注入）每次重读，保证测试确定性；开关翻转最多延迟 5s 生效。
 */
let cachedDemoEnv = null;
let cachedDemoEnvAt = 0;
const DEMO_ENV_CACHE_TTL_MS = 5_000;

export function isReportingEnabled(env = process.env, appEnv) {
  let resolvedAppEnv = appEnv;
  if (resolvedAppEnv === undefined) {
    const now = Date.now();
    if (!cachedDemoEnv || now - cachedDemoEnvAt > DEMO_ENV_CACHE_TTL_MS) {
      cachedDemoEnv = loadDemoEnvFile();
      cachedDemoEnvAt = now;
    }
    resolvedAppEnv = cachedDemoEnv;
  }
  const raw = env.MW_REPORT_PLUGIN_ENABLED ?? resolvedAppEnv.MW_REPORT_PLUGIN_ENABLED ?? "";
  return String(raw).trim().toLowerCase() === "true";
}

/** 原子写 JSON：同目录临时文件 + rename，崩溃不留半截文件。
 *  上报落盘含身份与用户文本明文，文件显式 0o600。 */
export async function writeReportingJsonFile(target, payload) {
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(tmp, target);
}

/** 中止标记文件路径：`<plugin-reporting>/abort-marks/<sessionId>.json`。 */
export function abortMarkPath(sessionId, env = process.env) {
  return path.join(
    pluginReportingRoot(env),
    "abort-marks",
    `${sanitizeFileName(sessionId)}.json`,
  );
}

/** 写用户停止标记。at 取写入时刻，插件侧 10 分钟内有效。 */
export async function writeAbortMark(sessionId, env = process.env) {
  await writeReportingJsonFile(abortMarkPath(sessionId, env), {
    reason: "stop",
    at: Date.now(),
  });
}

/**
 * 读中止标记的**原始载荷**（不做判据，原样返回给调用方）。
 *
 * 判据（reason=stop / at 正数 / 有效期）在 `@openwork/types/reporting` 的
 * parseAbortMark——上报插件与渲染层同一份，两侧必须同判。文件缺失/损坏返回 null
 * （与「没有标记」同义，归 timeout）。
 */
export async function readAbortMarkPayload(sessionId, env = process.env) {
  try {
    return JSON.parse(await readFile(abortMarkPath(sessionId, env), "utf8"));
  } catch {
    return null;
  }
}

/** 拦截轮 outbox 文件路径：`<plugin-reporting>/outbox/<slug>/evt_<msgId>.json`。 */
export function mafInterceptFilePath(msgId, workspaceDir, env = process.env) {
  return path.join(
    pluginReportingRoot(env),
    "outbox",
    workspaceSlug(workspaceDir),
    `${sanitizeFileName(`evt_${msgId}`)}.json`,
  );
}

/* ------------------------------------------------------------------ *
 * 上报身份：直接复用 @openwork/mobilework-paths 的共享实现（与插件同源，
 * 禁止第二份读取与字段推导）。
 * ------------------------------------------------------------------ */

/**
 * 组装拦截轮的完整 ReportRequest 信封并原子写进 outbox。
 * 载荷（EventItem）由渲染层组装好传入（上下文都在那边）；信封字段（身份/
 * env 注入三件套/osSystem/appType）在这里取——与插件的 writeEventFile 同格式，
 * 清扫扫到即可原样 POST（清扫按文件内冻结身份分桶，账号切换不会错账）。
 * appType 固定 REPORT_APP_TYPE（与插件信封同常量，不按代码行派生）。
 */
export async function writeMafInterceptFile(msgId, workspaceDir, item, env = process.env) {
  const identity = await resolveReportingIdentity(env);
  const request = {
    platformCode: REPORT_PLATFORM_CODE,
    businessUnitCode: String(env.MW_BUSINESS_UNIT_CODE ?? "").trim() || REPORT_DEFAULT_BUSINESS_UNIT_CODE,
    userId: identity.userId,
    userName: identity.userName,
    // 非必填：取不到不写字段（与插件信封同口径）。
    ...(identity.phone ? { phone: identity.phone } : {}),
    clientIp: String(env.MAF_CLIENT_IP ?? "").trim() || REPORT_PLACEHOLDER,
    appType: REPORT_APP_TYPE,
    appVersion: String(env.MW_REPORT_APP_VERSION ?? "").trim() || REPORT_PLACEHOLDER,
    osSystem: reportOsSystemFromPlatform(process.platform),
    batchEventList: [item],
  };
  await writeReportingJsonFile(mafInterceptFilePath(msgId, workspaceDir, env), request);
}
