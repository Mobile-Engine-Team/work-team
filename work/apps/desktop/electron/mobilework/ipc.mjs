import { assertContextUsageRequest, readContextUsage } from "./context-usage.mjs";
// MobileWork IPC surface. A single `mobilework:invoke` channel dispatches to
// named actions so the renderer only needs one bridge method. Registered from
// main.mjs via registerMobileWorkIpc(ipcMain).

import {
  createMobileWorkIpcErrorBody,
  normalizeMobileWorkIpcResult,
} from "@openwork/types/ipc-errors";
import { normalizeMobileWorkExtensionFailure } from "@openwork/types/extension-errors";
import { createMobileWorkTraceId } from "@openwork/types/error-diagnostics";
import * as store from "./store.mjs";
import { checkSecureStorage, secureStorageStatus } from "./secret-vault.mjs";
import * as oidc from "./oidc.mjs";
import * as sms from "./sms-login.mjs";
import * as sim from "./sim-login.mjs";
import { withAccessToken } from "./oidc-pure.mjs";
import { oidcWebLoginUrl, ADMIN_CONSOLE_WEB_HASH, YUNXI_MY_USAGE_WEB_HASH, isTrustedAccountExternalUrl, kfFeedbackUrl, portalBaseUrl, cloudWebOrigin } from "./endpoints.mjs";
import { cloudFetch } from "./cloud-tls.mjs";
import { logger } from "./logger.mjs";
import { sanitizedUrlForLog } from "../security/url-log.mjs";
import { feedbackSubmitUrl } from "./endpoints.mjs";
import { readProductVersionSync } from "./build-info.mjs";
import { pluginReportingRoot, resolveReportingIdentity, resolveReportAuthorization } from "@openwork/mobilework-paths";
import * as feedbackReport from "./feedback-report.mjs";
import * as permissionAudit from "./permission-audit.mjs";
import * as networkDiagnostics from "./network-diagnostics.mjs";
import { managedEngineLogDir } from "./engine-otel-log.mjs";
import path from "node:path";
import { createRequire } from "node:module";
import * as metrics from "./metrics.mjs";
import * as automation from "./automation.mjs";
import * as engine from "./engine.mjs";
import { runInSkillFileScope } from "./skill-filesystem.mjs";
import * as mcpServers from "./mcp-servers.mjs";
import { resolveLastGatewayModelCallId } from "./model-proxy.mjs";
import { getGlobalProvidersPath } from "../runtime.mjs";
import * as presets from "./presets.mjs";
import { readPresetAssetMapping } from "./preset-asset-mapping.mjs";
import { readPresetVersionRecords, writePresetVersionRecord } from "./preset-versions.mjs";
import { markRequiredSkillPackagePendingApply } from "./required-skill-asset-sync.mjs";
import * as myExperts from "./my-experts.mjs";
import { importMyExpertPackage } from "./my-experts-import.mjs";
import {
  uninstallExpertPackage,
  unpublishExpertPackageFromStore,
} from "./expert-global-publish.mjs";
import { readExpertCatalogOrRebuild } from "./expert-catalog.mjs";
import {
  clearExpertSessionBinding,
  setExpertSessionBinding,
} from "./expert-session-bindings.mjs";
import { mobileworkExpertPackageDir } from "@openwork/mobilework-paths";
import { fingerprintExpertDirectory, zipExpertDirectory } from "./expert-package-export.mjs";
import * as maf from "./maf.mjs";
import { readEngineTraceparent } from "./engine-trace-registry.mjs";
import { runWithSessionTraceContext } from "./session-trace-context.mjs";
import * as lingxiKb from "./lingxi-kb.mjs";
import {
  listMafSessionDegradedSessions,
  markMafSessionDegraded,
} from "./maf-session-degrade.mjs";
import * as assetsProxy from "./assets-proxy.mjs";
import {
  registerPreviewDirectory,
  revokePreviewDirectory,
} from "./preview-http-server.mjs";
import { ensureExpertManagerSkillFromIpc, inspectExpertManagerSkillFromIpc } from "./system-skill-ipc.mjs";
import { isManagedLocalWorkspacePath } from "./workspace-guard.mjs";
import { DESKTOP_PATH_ACTION } from "../security/desktop-capability-policy.mjs";
import { migrateMobileWorkSkillCreatorRegistries } from "./mobilework-skill-creator-registry-migration.mjs";
import {
  filterRetiredExperts,
  RETIRED_EXPERT_IDS,
} from "./retired-experts.mjs";
import * as digitalEmployeeDispatch from "./digital-employees/dispatch.mjs";
import { activeAccountRoot } from "../account-scoped-env.mjs";

let listLocalWorkspacePaths = async () => [];
let desktopShell = null;
let legacyAgentSkillsDir = null;
let beforeAuthLogout = async () => undefined;
let promptEnhancement = null;
let afterAuthLogout = async () => undefined;
let restartSecureStorage = null;
let hiddenExpertIds = RETIRED_EXPERT_IDS;
let listNativeModelCatalog = async () => [];
// 「云端模型策略」会话登记实现由 main.mjs 装配（工厂 + 云策略缓存都在主进程）。
// 未装配时该用例明确返回 model-policy-unavailable，不影响其他 IPC 用例。
let modelPolicy = null;
// 安全整改 #60：预览目录登记等「读取本机路径」能力的授权经纪人（main.mjs 注入）。
let pathAccess = null;
// 「打包到桌面」的落盘目录：main.mjs 在 HOME 重定向前注入（systemHomeDir 派生）。
let feedbackDesktopDir = "";

const EXTENSION_ENGINE_ACTIONS = new Set([
  "engine:createSkill",
  "engine:updateSkillMetadata",
  "engine:listSkills",
  "engine:removeSkill",
  "engine:registerConnector",
  "engine:removeConnector",
  "engine:writeSkillFile",
  "engine:installExpert",
  "engine:installTeam",
  "engine:inspectMyExpert",
  "engine:syncMyExpertPackage",
  "engine:installSkillPackage",
  "engine:inspectSkillPackage",
  "engine:inspectSkillManagerMigration",
  "engine:inspectMobileWorkSkillCreatorMigration",
  "engine:migrateLegacySkillManager",
  "engine:migrateLegacyMobileWorkSkillCreator",
  "engine:installSkillZipPackage",
  "engine:installPresetZipPackage",
  "engine:ensureExpertManagerSkill",
  "engine:inspectExpertManagerSkill",
  "engine:installUserSkillPackage",
]);

function isExtensionAction(action) {
  return typeof action === "string" && (EXTENSION_ENGINE_ACTIONS.has(action)
    || action.startsWith("expertManager:")
    || action.startsWith("myExperts:")
    || action.startsWith("experts:"));
}

function extensionFallbackCauseCode(action) {
  if (action.startsWith("engine:")) return "io_error";
  if (action.startsWith("myExperts:")) return "sync-failed";
  if (action.startsWith("experts:")) return "sync-failed";
  return "expert-manager-failed";
}

// 索引条目 → 渲染层视图：globalAgentFiles 与 packagePath 是主进程回收/对账用的
// 内部实现细节，不透出。排序按 kind 再 name，方便渲染层按 kind 分组。
function expertCatalogEntryView(entry) {
  return {
    id: entry.id,
    kind: entry.kind,
    slug: entry.slug,
    packageType: entry.packageType,
    name: entry.name,
    primaryAgentId: entry.primaryAgentId,
    agentIds: entry.agentIds,
    subagentIds: entry.subagentIds,
    memberCount: entry.memberCount,
    skillIds: entry.skillIds,
    ...(entry.assetId ? { assetId: entry.assetId } : {}),
    ...(entry.packageVersion ? { packageVersion: entry.packageVersion } : {}),
    // 包内容级版本：自动化任务把专家绑定到会话时需要作为 revision，缺了会被判定「版本未核验」。
    ...(entry.packageRevision ? { packageRevision: entry.packageRevision } : {}),
    installedAt: entry.installedAt,
    updatedAt: entry.updatedAt,
  };
}

async function listExpertCatalogEntries() {
  const catalog = await readExpertCatalogOrRebuild();
  // 内置团队显示名以 teams/manifest.json 为准（包内 expert.json 是三方交付原名，
  // 召唤面板等 catalog 界面若直用会与首页/专家团广场不一致）。
  const entries = filterRetiredExperts(
    Object.values(catalog?.entries ?? {}),
    hiddenExpertIds,
  );
  const named = await presets.applyPresetTeamDisplayNames(entries);
  return {
    ok: true,
    entries: named
      .map(expertCatalogEntryView)
      .sort((left, right) =>
        left.kind === right.kind
          ? String(left.name).localeCompare(String(right.name))
          : String(left.kind) < String(right.kind) ? -1 : 1,
      ),
  };
}

// catalogId 形如 `<kind>:<slug>`（expert-catalog.mjs 的 catalogEntryId）。
// slug 本身可能含 ":" 吗？—— slug 由 assertPathSegment 把关，不含路径分隔符，
// 但理论上可以含冒号；按第一个 ":" 切分，剩余部分整体当 slug。
function parseExpertCatalogId(catalogId) {
  const text = typeof catalogId === "string" ? catalogId.trim() : "";
  const sep = text.indexOf(":");
  if (sep <= 0 || sep === text.length - 1) return null;
  return { kind: text.slice(0, sep), slug: text.slice(sep + 1) };
}

// 带 downloadId 的资产下载请求：把主进程下载进度推回发起调用的 renderer。
// 不带 downloadId 时返回 null，下载路径保持原行为（零事件）。
function assetsDownloadProgress(downloadId, sender) {
  if (
    typeof downloadId !== "string"
    || !downloadId.trim()
    || typeof sender?.send !== "function"
  ) return null;
  const id = downloadId.trim();
  return (loaded, total) => {
    sender.send("assets:download-progress", { downloadId: id, loaded, total });
  };
}

// 意见箱上报所需路径集合：userData（暂存/应用日志）、desktop（落盘）、
// 数据上报插件日志（mobilework-paths 的 pluginReportingRoot，与插件/reporting-io
// 同源推导：report-trace.log 及轮转备份在根目录下，outbox/abort-marks 等子目录不进包）、
// 引擎日志：账号根递归收集，含沙箱审批/审计；共享根登录态只收顶层 MAF 等日志。
// 分区前缀与目录顺序（= 打包期丢弃优先级）由 feedback-report.mjs 的 buildFeedbackLogDirs 定，
// 引擎目录的账号口径由 buildFeedbackEngineLogDirs 收口。
// electron 不可用（node --test 直跑本文件）时返回空串，由调用方明确降级。
function feedbackReportPaths() {
  try {
    const { app } = createRequire(import.meta.url)("electron");
    const userDataDir = app.getPath("userData");
    const appLogDir = path.join(userDataDir, "logs");
    // 账号级引擎日志根（沙箱审计记录所在）优先：登录态下不把共享 logs/engine 全树打进包里，
    // 避免一个账号的意见箱带出另一个账号的审计记录；共享树的顶层文件（MAF 送检日志、
    // 知识库日志）仍要收，见 buildFeedbackEngineLogDirs。未登录/未注入时回落到共享推导。
    const accountEngineLogDir = process.env.MOBILE_CODER_LOG_ROOT?.trim();
    const logDirs = feedbackReport.buildFeedbackLogDirs({
      appLogDir,
      reportingLogDir: pluginReportingRoot(),
      engineLogDirs: feedbackReport.buildFeedbackEngineLogDirs({
        accountEngineLogDir,
        sharedEngineLogDir: managedEngineLogDir(appLogDir),
      }),
    });
    return {
      userDataDir,
      // desktopDir 由 main.mjs 在 HOME 重定向前注入；此处不能再问 app.getPath("desktop")——
      // dev 下重定向后首次解析会落到虚拟 home 下不存在的 Desktop（写入 ENOENT）。
      desktopDir: feedbackDesktopDir,
      logDirs,
    };
  } catch {
    return { userDataDir: "", desktopDir: "", logDirs: [] };
  }
}

/**
 * 预览目录登记前的路径授权（#60）：服务端解析出的目录可能是工作区外的交付/知识库目录，
 * 授权经纪人按「工作区 / 对话框选择 / 本会话确认」判定；目录读取权限只授予已确认的目录。
 */
async function registerGuardedPreviewDirectory(directory) {
  if (!pathAccess) throw new Error("预览目录能力未就绪（安全策略缺失）");
  const authorized = await pathAccess.authorize({
    action: DESKTOP_PATH_ACTION.PREVIEW_DIRECTORY,
    targetPath: directory,
  });
  if (!authorized.ok) throw new Error("未允许读取该预览目录（安全策略）");
  return await registerPreviewDirectory(authorized.path);
}

async function dispatch(action, payload = {}, sender = null) {
  switch (action) {
    case "auth:identity":
      await store.currentSession();
      return store.identitySnapshot();
    case "auth:retryIdentity":
      await store.retryIdentityChange(payload.operationId);
      return store.identitySnapshot();
    case "prompt:enhance":
      return promptEnhancement.enhance(payload, sender);
    case "prompt:cancelEnhance":
      return promptEnhancement.cancel(payload, sender);
    // ---- accounts / auth ----
    case "auth:list":
      return { accounts: await store.listAccounts() };
    case "auth:listRemote":
      return {
        accounts: await store.listRemoteAccounts(payload.authServer),
      };
    case "auth:login": {
      promptEnhancement?.cancelAll();
      const result = await store.login(payload.username, payload.password, payload.authServer);
      if (result.ok) {
        await store.saveSession(result.account, payload.remember);
      }
      return result;
    }
    case "auth:oidc:start":
      // Renderer triggers OIDC login - opens the system browser.
      // The actual login result arrives as a deep-link callback handled
      // by main.mjs (not via IPC), which flushes the result to the renderer.
      return await oidc.startOidcLogin();

    case "auth:oidc:cancel":
      // Cancel an in-flight OIDC login - closes the loopback server, clears
      // pending state, and emits a cancel result so the renderer resets.
      oidc.cancelOidcLogin();
      return { ok: true };

    // SMS login: 手机号 + 短信验证码登录（rbacmgr /www/auth/*）。发码走
    // getSmsAuthCode（含 tianai 滑块校验），登录提交走 loginWithSmsCode，
    // 与 OIDC 共用 emitLoginResult → finalizeWithAccessToken 出口。
    case "auth:sms:get-code":
      // IPC 载荷是动态 JSON，具体字段由渲染层表单与服务端契约保证；这里只做形状声明。
      return await sms.getSmsAuthCode(/** @type {Parameters<typeof sms.getSmsAuthCode>[0]} */ (payload));
    case "auth:sms:login":
      return await sms.loginWithSmsCode(/** @type {Parameters<typeof sms.loginWithSmsCode>[0]} */ (payload));

    // SIM login: SIM 卡快捷认证（需规 §4.1 / 接口规范 §2）。滑块在推送接口
    // auth:sim:trigger（POST /www/auth/login/sim，4006 下发滑块图）上完成，
    // 通过后 auth:sim:login 轮询 /www/auth/login/sim/result 等待手机端确认，
    // 成功走与短信/OIDC 同一 emitLoginResult 出口（channel: "sim"）。
    case "auth:sim:trigger":
      return await sim.triggerSimPush(payload);
    case "auth:sim:login":
      return await sim.loginWithSimCode(payload);
    // 切离 SIM 页签 / 登出：中止在途的 sim/result 轮询，被中止的等待不产生结果。
    case "auth:sim:cancel":
      return { ok: true, cancelled: sim.cancelSimLogin() };

    case "auth:storage:retry":
      return { secureStorage: checkSecureStorage({ retry: true }) };
    case "auth:storage:restart": {
      const storage = secureStorageStatus();
      if (storage?.state !== "unavailable" || storage.recovery !== "restart") {
        throw new Error("安全存储当前不需要重启");
      }
      if (!restartSecureStorage) throw new Error("安全存储重启入口未就绪");
      restartSecureStorage();
      return { ok: true };
    }
    case "auth:current": {
      let session = await store.currentSession();
      const secureStorage = secureStorageStatus();
      if (secureStorage?.state === "unavailable") return { account: null, secureStorage };
      const storageResult = secureStorage ? { secureStorage } : {};
      if (session?.account?.id && session.oidc) {
        // 安全决策(2026-08-26，同日修订)：一律先探活 —— /gm/client/ping 是
        // 会话有效性的唯一判定源(不再做本地 accessTokenExpiresAt 短路)。
        // invalid(非200业务码/401/403)登出清会话、退回登录页；unknown(网络/服务
        // 异常)不登出、放行进应用并透传 unknown 结论——断网即清会话的破坏性
        // 代价过高，暂时从宽。主进程 whenReady 启动剧本另有非阻塞兜底探活。
        // oidc 对象(含 accessToken)不下发渲染层：只返回账号 + 校验结论三态。
        // digitalEmployeeDid 从登录身份加密信封（随 session.json 落盘）叠到响应 account 上，
        // 不写入 session.account / current-account.json。
        session = await oidc.ensureValidOidcSession({ account: session.account, oidc: session.oidc });
        const oidcValidation = session.oidcValidation?.state;
        if (!session.account) {
          return { account: null, oidcValidation, ...storageResult };
        }
        return {
          account: await store.accountWithSkillDigitalEmployeeDid(session.account),
          oidcValidation,
          ...storageResult,
        };
      }
      if (session?.account) {
        return {
          ...session,
          account: await store.accountWithSkillDigitalEmployeeDid(session.account),
          ...storageResult,
        };
      }
      return { ...session, ...storageResult };
    }
    case "auth:oidc:token": {
      // 安全决策(2026-08-15): 向渲染层提供 OIDC access token 的受控通道。
      // 只返回 access token(不含 refresh/id token);每次调用都经
      // resolveOidcAccessToken 强制在线校验,过期或失效立即登出。
      // 渲染层约定:token 仅内存中使用,禁止持久化。
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) return { ok: false, error: "未登录或 OIDC 会话已失效" };
      const session = await store.currentSession();
      return {
        ok: true,
        accessToken,
        expiresAt: session?.oidc?.accessTokenExpiresAt ?? null,
      };
    }
    case "auth:register": {
      const result = await store.register(
        payload.username,
        payload.password,
        payload.displayName,
      );
      return result;
    }
    case "auth:logout": {
      oidc.stopTokenValidationTimer();
      // Revoke synchronously, capture the old token and clear local identity in
      // one transaction. A delayed IdP reply must never clear a newer login.
      const accessToken = await store.logoutAndCaptureOidcToken();
      await beforeAuthLogout();
      // RP-Initiated Logout is best-effort after local revocation has finished.
      try {
        if (accessToken) await oidc.endOidcSession(accessToken);
      } catch {
        // Local identity is already cleared even when the IdP is unavailable.
      }
      // 本地会话已清：通知依赖方（remote control 读到空会话即断开）。
      await afterAuthLogout();
      return { ok: true };
    }

    case "account:openExternal": {
      // 查看明细（/#/p/admin/usage）：旧逻辑，主进程把 access_token 拼进
      // 渲染层传入的 URL 再打开系统浏览器，token 不经过渲染进程。
      const url = typeof payload.url === "string" ? payload.url.trim() : "";
      if (!url) {
        return { ok: false, error: "URL 为空" };
      }
      if (!desktopShell?.openExternal) {
        return { ok: false, error: "桌面外链能力尚未就绪" };
      }
      // 拼 token 前必须先确认目标是主进程 SSOT 派生过的门户/官网 origin
      // （序号 61）：渲染层失陷时不能把 access_token 带到任意站点。
      if (!isTrustedAccountExternalUrl(url)) {
        logger.warn(`[security] account-open blocked reason=untrusted_origin target=${sanitizedUrlForLog(url)}`);
        return { ok: false, error: "仅允许打开门户/账号相关地址" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      await desktopShell.openExternal(withAccessToken(url, accessToken));
      return { ok: true };
    }

    /**
     * OIDC web login + 系统浏览器打开的共享实现。管理控制台 / 我的用量仅跳转
     * hash 不同，其余逻辑完全一致。
     */
    case "account:openAdminExternal":
    case "account:openUsageExternal": {
      const jump =
        action === "account:openAdminExternal"
          ? { hash: ADMIN_CONSOLE_WEB_HASH, label: "管理控制台" }
          : { hash: YUNXI_MY_USAGE_WEB_HASH, label: "我的用量" };

      if (!desktopShell?.openExternal) {
        return { ok: false, error: "桌面外链能力尚未就绪" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      const loginResult = await oidc.openOidcWebLogin(accessToken);
      if (!loginResult.ok) {
        return { ok: false, error: loginResult.error || "获取 WEB 登录凭证失败" };
      }
      const jumpUrl = oidcWebLoginUrl(jump.hash, loginResult);
      if (!jumpUrl) {
        return { ok: false, error: `构造${jump.label}跳转地址失败` };
      }
      await desktopShell.openExternal(jumpUrl);
      return { ok: true };
    }

    case "account:fetchRemainTokenPoint": {
      // 用量余额（积分）：主进程用 OIDC access token POST 查询本月剩余积分，
      // token 不经过渲染进程；接口 origin 由 CMCC_BASE 派生。
      if (!portalBaseUrl()) {
        return { ok: false, error: "门户地址未配置（缺少 CMCC_BASE）" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      const result = await oidc.fetchRemainTokenPoint(accessToken);
      if (!result.ok) {
        return {
          ok: false,
          error: result.error || "获取用量余额失败",
          apiResponse: result.apiResponse ?? null,
          httpStatus: result.httpStatus ?? null,
        };
      }
      return { ok: true, balance: result.balance, total: result.total ?? null };
    }

    case "account:fetchPointUsed": {
      // 单轮积分消耗（消息尾部「共消耗」）：主进程用 OIDC access token 按 x-msg-id
      // 查询，token 不经过渲染进程；接口异常时渲染层显示「—」。
      if (!portalBaseUrl()) {
        return { ok: false, error: "门户地址未配置（缺少 CMCC_BASE）" };
      }
      const msgId = typeof payload?.msgId === "string" ? payload.msgId.trim() : "";
      if (!msgId) {
        return { ok: false, error: "缺少 x-msg-id" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      const result = await oidc.fetchPointUsed(accessToken, msgId);
      if (!result.ok) {
        return {
          ok: false,
          error: result.error || "获取积分消耗失败",
          apiResponse: result.apiResponse ?? null,
          httpStatus: result.httpStatus ?? null,
        };
      }
      return { ok: true, points: result.points };
    }

    case "account:checkMessage": {
      // 轮次结束确认（接口 4）：x-msg-id + x-msg-status（success/fail）结算该轮，
      // 失败轮由云端返还积分。model-proxy 记录了该轮最后一次网关调用的
      // x-model-call-id：带上它让云端核对这次调用是否已入账，未入账时按 2s × 10 次
      // 重试后自动退回不带 id 的老请求（见 oidc.checkMessageWithModelCallGuard）。
      // token 不经过渲染进程；失败不阻塞界面（结果只影响日志）。
      if (!portalBaseUrl()) {
        return { ok: false, error: "门户地址未配置（缺少 CMCC_BASE）" };
      }
      const msgId = typeof payload?.msgId === "string" ? payload.msgId.trim() : "";
      if (!msgId) {
        return { ok: false, error: "缺少 x-msg-id" };
      }
      const status = payload?.status;
      if (status !== "success" && status !== "fail") {
        return { ok: false, error: "x-msg-status 非法" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      const result = await oidc.checkMessageWithModelCallGuard(
        accessToken,
        msgId,
        status,
        resolveLastGatewayModelCallId(msgId),
      );
      if (!result.ok) {
        return {
          ok: false,
          error: result.error || "确认会话状态失败",
          apiResponse: result.apiResponse ?? null,
          httpStatus: result.httpStatus ?? null,
        };
      }
      return { ok: true, refundedPoints: result.refundedPoints };
    }

    case "feedback:open": {
      // 意见反馈：主进程用 OIDC access token 调 /gm/user/kf/info，
      // 把返回的加密 token 拼进工单页后再打开系统浏览器。
      // access token 不经过渲染进程；工单 origin 优先范围内的域名 origin
      // （MOBILEWORK_CLOUD_WEB_ORIGIN，需求 4.4），未配置时回落 CMCC_BASE，不写死 IP。
      if (!desktopShell?.openExternal) {
        return { ok: false, error: "桌面外链能力尚未就绪" };
      }
      if (!cloudWebOrigin() && !portalBaseUrl()) {
        return { ok: false, error: "门户地址未配置（缺少 MOBILEWORK_CLOUD_WEB_ORIGIN / CMCC_BASE）" };
      }
      const accessToken = await oidc.resolveOidcAccessToken();
      if (!accessToken) {
        return { ok: false, error: "未登录或登录已过期" };
      }
      const kfToken = await oidc.fetchKfInfoToken(accessToken);
      if (!kfToken) {
        return { ok: false, error: "获取反馈凭证失败" };
      }
      const feedbackUrl = kfFeedbackUrl(kfToken);
      if (!feedbackUrl) {
        return { ok: false, error: "门户地址未配置（缺少 CMCC_BASE）" };
      }
      await desktopShell.openExternal(feedbackUrl);
      return { ok: true };
    }

    // ---- assets platform (OIDC token stays in main) ----
    case "assets:fetch": {
      if (typeof payload.path !== "string" || !payload.path.trim()) {
        return { ok: false, error: "资产请求路径为空" };
      }
      return await assetsProxy.proxyAssetsFetch({
        path: payload.path,
        method: payload.method,
        headers: payload.headers,
        bodyBase64: payload.bodyBase64,
        cache: payload.cache,
      }, assetsDownloadProgress(payload.downloadId, sender));
    }
    // ---- HTML 预览的同目录资源（loopback HTTP，每预览独立端口）----
    // 渲染层拿到服务端解析出的绝对目录后换取 handle + baseUrl，iframe 直接 src 加载。
    // 每个预览一个端口 = storage 互不可见的隔离边界；切换预览时 revoke 旧 handle（关端口）。
    case "preview:registerDirectory":
      return await registerGuardedPreviewDirectory(payload?.directory);
    case "preview:revokeDirectory":
      return { revoked: await revokePreviewDirectory(payload?.handle) };
    // ---- model config (Phase 7) ----
    case "session:contextUsage": {
      assertContextUsageRequest(payload);
      const state = await store.listModelsWithState();
      return { usage: readContextUsage({ sessionId: payload.sessionId, messages: payload.messages, models: state.models }) };
    }
    case "models:list":
      return store.listModelsWithState();
    case "models:listNativeCatalog":
      return { options: await listNativeModelCatalog() };
    case "models:refreshOfficial":
      return store.refreshOfficialModels();
    case "models:innerProviderIds":
      // 官方（内部）模型 provider id 集合：积分结算/展示的 inner/outer 判定与上报
      // modelSource 同源（同一份派生与优先级，见 store.innerProviderIdsForRenderer）。
      // 集合只含 provider id，不含任何凭据。
      return { ok: true, ids: await store.innerProviderIdsForRenderer() };
    case "models:save":
      return store.saveModels(payload.models, { expectedRevision: payload.expectedRevision });
    case "models:setOfficialMaf":
      return store.setOfficialMaf(payload.enabled);

    // ---- 云端模型策略（深度洞察发送前登记会话能力 + 失败补拉）----
    // 登记立即完成（主进程内存），云端补拉由实现侧 fire-and-forget，这里不等待网络：
    // 该 IPC 位于发送热路径，不能被配置拉取拖慢。失败只让 auto-router 候选清单回退
    // 内置值，绝不阻断发送；载荷非法/未装配按结构化失败返回，由渲染层静默。
    case "modelPolicy:prepareSession": {
      const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
      const capabilityId = typeof payload?.capabilityId === "string" ? payload.capabilityId.trim() : "";
      if (!sessionId || !capabilityId) {
        return { ok: false, errorCode: "invalid-payload", error: "模型策略会话登记参数不完整。" };
      }
      if (!modelPolicy) {
        return { ok: false, errorCode: "model-policy-unavailable", error: "主进程未装配云端模型策略。" };
      }
      return await modelPolicy.prepareSession({ sessionId, capabilityId });
    }
    // 会话内切换/退出专家后撤销登记：让该会话后续 auto 调用回到内置清单，不再沿用
    // 旧能力的云端候选。与 prepareSession 一样立即完成、绝不阻塞发送。
    case "modelPolicy:forgetSession": {
      const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
      if (!sessionId) {
        return { ok: false, errorCode: "invalid-payload", error: "模型策略会话解绑参数不完整。" };
      }
      if (!modelPolicy || typeof modelPolicy.forgetSession !== "function") {
        return { ok: false, errorCode: "model-policy-unavailable", error: "主进程未装配云端模型策略。" };
      }
      return await modelPolicy.forgetSession({ sessionId });
    }

    // ---- MCP connector 全局注册表(mcp-servers.mjs,机器级 SSOT)----
    // 注册/删除/连接断开仍走 engine:registerConnector / engine:removeConnector
    // (签名与返回结构不变);这里只暴露读列表与每工作区开关、meta 写透。
    case "mcp:list":
      return mcpServers.listMcpServers();
    case "mcp:setWorkspaceEnabled":
      return mcpServers.setWorkspaceEnabled(payload.serverName, payload.workspaceId, payload.enabled !== false);
    case "mcp:saveConnectorMeta":
      return mcpServers.saveConnectorMeta(payload.serverName, {
        secrets: payload.secrets,
        custom: payload.custom,
        baseSettings: payload.baseSettings,
      });

    // ---- per-account scoped JSON store ----
    case "store:read":
      return { value: await store.readScoped(payload.accountId, payload.path, payload.fallback ?? null, payload.strict === true) };
    case "store:write":
      return { ok: await store.writeScoped(payload.accountId, payload.path, payload.value) };
    case "store:listDir":
      return { entries: await store.listScopedDir(payload.accountId, payload.path) };

    // ---- metrics (管理者视图) ----
    case "metrics:record":
      return metrics.recordRun(payload.accountId, payload.event);
    case "metrics:overview":
      return metrics.getOverview(payload.accountId, payload.fromDay, payload.toDay);
    case "metrics:agents":
      return metrics.getAgentDetails(payload.accountId, payload.fromTs, payload.toTs);
    case "metrics:exportCsv":
      return { csv: await metrics.exportCsv(payload.accountId, payload.fromDay, payload.toDay) };

    // ---- automation (自动化) ----
    case "automation:list":
      return { jobs: await automation.listJobs(payload.accountId) };
    case "automation:createBatch":
      return { jobs: await automation.createJobs(payload.accountId, payload.input) };
    case "automation:save":
      return { job: await automation.saveJob(payload.accountId, payload.job) };
    case "automation:patch":
      return { job: await automation.patchJob(payload.accountId, payload.jobId, payload.patch) };
    case "automation:linkSession":
      return { job: await automation.linkJobSession(payload.accountId, payload.jobId, payload.link) };
    case "automation:unlinkSession":
      return { job: await automation.unlinkJobSession(payload.accountId, payload.jobId, payload.sessionId) };
    case "automation:delete":
      return automation.deleteJob(payload.accountId, payload.jobId);
    case "automation:setEnabled":
      return automation.setJobEnabled(payload.accountId, payload.jobId, payload.enabled);
    case "automation:recordRun":
      return automation.recordRun(payload.accountId, payload.run);
    case "automation:updateRun":
      return automation.updateRun(payload.accountId, payload.jobId, payload.runTs, payload.patch);
    case "automation:deleteRun":
      return automation.deleteRun(payload.accountId, payload.jobId, payload.runTs);
    case "automation:deleteRunsForJob":
      return automation.deleteRunsForJob(payload.accountId, payload.jobId);
    case "automation:runs":
      return { runs: await automation.listRuns(payload.accountId) };
    case "automation:calendar":
      return { events: await automation.calendarEvents(payload.accountId, payload.fromTs, payload.toTs) };
    case "automation:next":
      return { ts: await automation.nextOccurrence(payload.accountId, payload.jobId) };

    // ---- engine integration (real SKILL.md / mcp.json / providers) ----
    case "engine:createSkill":
      return engine.createSkill(payload.projectDir, payload.skill, { overwrite: payload.overwrite === true });
    case "engine:updateSkillMetadata":
      return engine.updateSkillMetadata(payload.projectDir, payload.skill, { overwrite: payload.overwrite === true });
    case "engine:listSkills":
      return { skills: await engine.listSkillFiles(payload.projectDir) };
    case "engine:removeSkill":
      return engine.removeSkill(payload.projectDir, payload.id);
    case "engine:registerConnector":
      return engine.registerConnectorMcp(payload.projectDir, payload.serverName, payload.server);
    case "engine:removeConnector":
      return engine.removeConnectorMcp(payload.projectDir, payload.serverName);
    case "engine:registerModelProvider":
      return engine.registerModelProvider(payload.projectDir, payload.provider);
    case "engine:registerGlobalModelProvider":
      return engine.registerGlobalModelProvider(getGlobalProvidersPath(), payload.provider);
    case "engine:writeSkillFile":
      return engine.writeSkillFile(payload.projectDir, payload.id ?? payload.name, payload.content, {
        overwrite: payload.overwrite === true,
      });
    case "engine:installExpert":
      return engine.installExpert(payload.projectDir, payload.slug, payload.source, { overwrite: payload.overwrite === true });
    case "engine:installTeam":
      return engine.installTeam(payload.projectDir, payload.slug, payload.source, { overwrite: payload.overwrite === true });
    case "engine:inspectMyExpert":
      return engine.inspectMyExpert(payload.slug);
    case "expertManager:context":
      return engine.prepareExpertManagerContext(payload.slug, payload.expectedRevision);
    case "expertManager:propose":
      return engine.createExpertManagerProposal(payload.slug, payload.expectedRevision, payload.proposal);
    case "expertManager:describe":
      return engine.describeExpertManagerProposal(payload.proposalId);
    case "expertManager:commit":
      return engine.commitExpertManagerProposal(payload.proposalId);
    case "expertManager:cancel":
      return engine.cancelExpertManagerProposal(payload.proposalId);
    case "engine:syncMyExpertPackage":
      if (!isManagedLocalWorkspacePath(payload.projectDir, await listLocalWorkspacePaths())) {
        return { ok: false, errorCode: "invalid-workspace", error: "只能同步到 MobileWork 已登记的本地工作空间" };
      }
      return engine.syncMyExpertPackage(payload.projectDir, payload.slug, payload.expectedRevision);
    case "engine:installSkillPackage":
      return engine.installSkillPackage(payload.projectDir, payload.id, { overwrite: payload.overwrite === true });
    case "engine:inspectSkillPackage":
      return engine.inspectSkillPackage(payload.projectDir, payload.id);
    case "engine:inspectSkillManagerMigration":
    case "engine:inspectMobileWorkSkillCreatorMigration":
      return engine.inspectMobileWorkSkillCreatorMigration();
    case "engine:migrateLegacySkillManager":
    case "engine:migrateLegacyMobileWorkSkillCreator": {
      const result = await engine.migrateLegacyMobileWorkSkillCreator(payload.mode);
      if (!result.ok) return result;
      const registries = await migrateMobileWorkSkillCreatorRegistries(store.configDir());
      if (!registries.ok) {
        return {
          ok: false,
          id: result.id,
          errorCode: "io_error",
          error: "mobilework-skill-creator 已安装，但账号 registry 迁移失败；旧 registry 状态已保留。",
        };
      }
      return { ...result, registryMigration: registries };
    }
    case "engine:installSkillZipPackage": {
      const zipBytes = payload.zipBytes
        ? Buffer.from(payload.zipBytes instanceof ArrayBuffer ? new Uint8Array(payload.zipBytes) : payload.zipBytes)
        : payload.zipBase64
          ? Buffer.from(String(payload.zipBase64), "base64")
          : null;
      return engine.installSkillZipPackage(payload.projectDir, zipBytes, {
        id: payload.id,
        overwrite: payload.overwrite === true,
        marketMarker: payload.marketMarker ? String(payload.marketMarker) : undefined,
      });
    }
    case "engine:installPresetZipPackage": {
      const zipBytes = payload.zipBytes
        ? Buffer.from(payload.zipBytes instanceof ArrayBuffer ? new Uint8Array(payload.zipBytes) : payload.zipBytes)
        : payload.zipBase64
          ? Buffer.from(String(payload.zipBase64), "base64")
          : null;
      return engine.installPresetZipPackage(payload.projectDir, zipBytes, {
        overwrite: payload.overwrite === true,
        assetId: payload.assetId,
        packageVersion: payload.packageVersion,
        assetName: payload.assetName,
        presetSourceId: payload.presetSourceId,
      });
    }
    case "engine:ensureExpertManagerSkill":
      return ensureExpertManagerSkillFromIpc();
    case "engine:inspectExpertManagerSkill":
      return inspectExpertManagerSkillFromIpc();
    case "engine:installUserSkillPackage":
      return engine.installUserSkillPackage(payload.projectDir, payload.id, {
        overwrite: payload.overwrite === true,
        sourceRoot: legacyAgentSkillsDir,
      });

    // ---- bundled presets (installer-shipped skills / agents / mcp) ----
    case "presets:list":
      return presets.readPresetManifest();
    case "presets:listTeams":
      return presets.readTeamsManifest();
    case "presets:listExperts":
      return presets.readExpertsManifest().then((manifest) => ({
        ...manifest,
        experts: filterRetiredExperts(manifest.experts, hiddenExpertIds),
      }));
    // 云端资产统一存储（MOBILEWORK_EXPERTS_DIR/installed）召唤落盘的专家/团队包
    // 携带的技能 id 集合；已安装技能列表据此隐藏随云端专家召唤带入的技能。
    case "experts:storeSkillRefs":
      // payload.slug 传值时只聚合单包（云端召唤完成后的来源打标）。
      return { skills: await presets.readStoreExpertSkillRefs(undefined, payload?.slug) };
    case "presets:expertContent":
      return { content: await presets.expertAgentContent(payload.id) };
    case "presets:assetMapping":
      // 当前环境的「内置 preset id → assetId」映射（动态更新用，PRD §3.2）；
      // 映射缺失时返回空对象，渲染层按「无云端资源」短路。
      return readPresetAssetMapping();
    case "presets:readVersionRecords":
      // 内置 preset 动态更新的本地版本记录（preset-versions.json，PRD §3.3）；
      // 文件缺失/损坏在模块内 fail-open 为空记录。
      return { ok: true, records: await readPresetVersionRecords() };
    case "presets:writeVersionRecord": {
      // upsert 单条记录（检查结论 / 安装成功后推进 version）。非法输入返回
      // ok:false，不抛——渲染层按 best-effort 丢弃（记录丢失由幂等检查自愈）。
      try {
        await writePresetVersionRecord(payload.assetId, payload.record);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    case "presets:markSkillPackagePendingApply": {
      // 系统技能云更新通道（组 C）：渲染层把安装包下载进主进程缓存后，标记
      // 「待 engineStart 前应用」（不在运行中重写被 watcher 监听的共享技能目录）。
      // 非法输入返回 ok:false，不抛——渲染层按 best-effort 丢弃（下次轮询重标）。
      try {
        const entry = await markRequiredSkillPackagePendingApply({
          skillId: payload.skillId,
          assetId: payload.assetId,
          version: payload.version,
        });
        return { ok: true, entry };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    // ---- user-created expert/team packages ----
    case "myExperts:list":
      return myExperts.readMyExpertsManifest().then((manifest) => ({
        ...manifest,
        experts: filterRetiredExperts(manifest.experts, hiddenExpertIds),
      }));
    case "myExperts:import":
      return importMyExpertPackage(payload);
    case "myExperts:delete": {
      const deleted = await myExperts.deleteMyExpertPackage({
        slug: payload.slug,
        expectedKind: payload.expectedKind,
        expectedRevision: payload.expectedRevision,
      });
      // 同步回收全局池文件 + 索引条目 + deny 基线。回收失败不反转删除——
      // 残留的池文件会在 Phase 3 启动 reconcile 时按孤儿清理。
      if (deleted?.ok) {
        await unpublishExpertPackageFromStore({ kind: "personal", slug: payload.slug }).catch(
          (error) => console.warn("[my-experts] 全局池回收失败：", error instanceof Error ? error.message : error),
        );
      }
      return deleted;
    }

    // ---- 专家统一存储（PRD unified-expert-store-global-agents §12）----
    // 渲染层的「已安装专家」全量列表与卸载入口；真相源在磁盘包目录，
    // 索引读不到就重建（readExpertCatalogOrRebuild 是唯一读取组合）。
    case "experts:catalogList":
      return await listExpertCatalogEntries();
    // 上架成功回写：把资产 platform assetId 绑到「我的专家」的 personal 条目，
    // 市场召唤同一专家即按 assetId 命中复用本地源，不再安装成冲突的 installed 条目。
    case "experts:bindAssetId":
      return engine.bindPersonalExpertAssetId(payload?.slug, payload?.assetId);
    // 资产包安装状态读回 / 终检：统一存储是用户级目录，payload 只带安装身份，
    // 不再接收 projectDir，也不做 isManagedLocalWorkspacePath 校验。
    case "experts:inspect":
      return engine.inspectPresetAssetInstallation(payload.assetId, payload.packageVersion);
    // 浮层按需取专家包头像：渲染层无文件系统权限，主进程按 kind/slug 读包目录头像。
    case "experts:avatar":
      return engine.readExpertAvatar(payload?.kind, payload?.slug);
    case "experts:finalize":
      return engine.finalizePresetAssetInstallation(
        {
          assetId: payload.assetId,
          packageVersion: payload.packageVersion,
          primaryAgentId: payload.primaryAgentId,
        },
        payload.runtimePrimaryAgentId,
      );
    case "experts:uninstall": {
      const parsed = parseExpertCatalogId(payload.catalogId);
      if (!parsed) {
        return {
          ok: false,
          errorCode: "invalid-catalog-id",
          error: "专家包标识无效（应为 <kind>:<slug>）。",
        };
      }
      return await uninstallExpertPackage(parsed);
    }
    // 会话 → 可修改专家 的登记/解绑。渲染层是「本会话在用哪个专家」的权威源，
    // 也是「能否修改」的唯一判据所在（expertManagerInvocationError）；主进程只如实
    // 记录，供引擎侧专家管理插件按 sessionID 解析目标包。详见 expert-session-bindings.mjs。
    case "experts:bindSession":
      return setExpertSessionBinding(payload);
    case "experts:unbindSession":
      return clearExpertSessionBinding(payload?.sessionId);
    case "experts:exportZip": {
      // 导出专家/专家团目录为 zip（发布资产中心）。
      const { kind, slug } = payload ?? {};
      const parsedKind = typeof kind === "string" ? kind.trim() : "";
      const parsedSlug = typeof slug === "string" ? slug.trim() : "";
      if (!parsedKind || !parsedSlug) {
        return { ok: false, error: "缺少 kind 或 slug 参数" };
      }
      try {
        const expertDir = mobileworkExpertPackageDir(parsedKind, parsedSlug);
        const { existsSync } = await import("node:fs");
        if (!existsSync(expertDir)) {
          return { ok: false, error: `未找到专家目录：${parsedKind}/${parsedSlug}` };
        }
        const zip = await zipExpertDirectory(expertDir);
        return {
          ok: true,
          filename: `${parsedSlug}.zip`,
          zipBase64: Buffer.from(zip).toString("base64"),
        };
      } catch (error) {
        console.error("[experts:exportZip] 打包失败:", error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "experts:contentMd5": {
      // 发布资产中心：注册成功后计算专家目录内容指纹，渲染层写入 registry contentMd5；
      // 口径与 exportZip 一致（fingerprintExpertDirectory 同 collectFiles 排除规则），
      // 指纹不变 ⇒ 发布 zip 内容不变，供「待上架/已上架（本地已更新）」比对。
      const { kind, slug } = payload ?? {};
      const parsedKind = typeof kind === "string" ? kind.trim() : "";
      const parsedSlug = typeof slug === "string" ? slug.trim() : "";
      if (!parsedKind || !parsedSlug) {
        return { ok: false, error: "缺少 kind 或 slug 参数" };
      }
      try {
        const expertDir = mobileworkExpertPackageDir(parsedKind, parsedSlug);
        const { existsSync } = await import("node:fs");
        if (!existsSync(expertDir)) {
          return { ok: false, error: `未找到专家目录：${parsedKind}/${parsedSlug}` };
        }
        return { ok: true, contentMd5: await fingerprintExpertDirectory(expertDir) };
      } catch (error) {
        console.error("[experts:contentMd5] 指纹计算失败:", error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // ---- MAF 合规检测 ----
    case "maf:config":
      // 渲染层可读配置（无 apiKey）。
      // dev 启动后 HOME 会重定向到隔离 runtime；store.configDir() 仍指向登录态实际落盘的
      // 系统用户 ~/.mobilework，必须显式传入，不能在 maf.mjs 里临时用 os.homedir()。
      return maf.getMafConfig(store.configDir());
    case "maf:moderate": {
      // 代理审核请求，密钥在主进程注入；失败向上抛，渲染层按 fail-mode 降级。
      const request = payload?.request ?? payload;
      // 会话级降级的兜底闸门：渲染层镜像可能还没收到广播，这里直接按共享日志挡下，
      // 保证「该会话后续所有送检一律跳过」不依赖推送时序（返回失败 = 不产生 MAF 流量，
      // 渲染层按 fail-mode 走它自己的降级）。
      const sessionId = request?.Extensions?.session_id;
      if (typeof sessionId === "string" && sessionId.length > 0
        && listMafSessionDegradedSessions().includes(sessionId)) {
        throw new Error("MAF session degraded: 本会话已跳过送检");
      }
      // 渲染层送检（输入/工具/终稿等，无流式面）没有 trace 上下文：按请求 Extensions 的
      // session_id / run_id 从引擎 run trace registry 读出当前 run 的 traceparent，
      // 作为 MAF span 父级，让渲染层发起的送检也并入会话 trace。Extensions 形状
      // 校验、文件读取、坏行/坏 traceparent 全在 readEngineTraceparent 内 fail-open
      // （返回 null = 保持独立 root trace，与改造前一致）。
      const parentTraceparent = readEngineTraceparent(request?.Extensions);
      return maf.moderate(request, {
        facet: payload?.facet,
        provider: payload?.provider,
        parentTraceparent,
      });
    }
    // 渲染层输出门控判定本会话 MAF 连不上：记入共享日志，引擎插件随即一并跳过。
    case "maf:degrade-session":
      return { ok: true, marked: markMafSessionDegraded(payload?.sessionId) };
    // 订阅时的一次性对齐：广播可能早于渲染层订阅。
    case "maf:degraded-sessions":
      return { ok: true, sessions: listMafSessionDegradedSessions() };

    // ---- 会话异常网络检测（SRS v1.1 4.2.7）----
    case "networkDiagnostics:run": {
      try {
        const report = await networkDiagnostics.runNetworkDiagnostics({
          endpoint: typeof payload?.endpoint === "string" ? payload.endpoint : null,
        });
        return { ok: true, report };
      } catch (error) {
        console.error(`[${action}] 网络检测失败:`, error);
        return {
          ok: false,
          code: "network_diagnostics_failed",
          traceId: createMobileWorkTraceId("network"),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // ---- 权限决策审计（SRS v1.1 4.1.5 / 4.1.6，落盘失败不打扰用户）----
    case "permission:audit:append": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: true };
      try {
        await permissionAudit.appendPermissionAuditRecord({
          userDataDir: paths.userDataDir,
          record: payload,
        });
      } catch (error) {
        console.error(`[${action}] 权限审计写入失败:`, error);
      }
      return { ok: true };
    }

    // ---- 意见箱一键上报（feedback-report.mjs：收集/打包/上传/取消）----
    case "feedback:report:prepareStaging": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      try {
        await feedbackReport.prepareFeedbackStagingDir({
          userDataDir: paths.userDataDir,
          requestId: String(payload?.requestId ?? ""),
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        // 非预期错误（如 fs ENOENT）也按结构化失败透传：原样 throw 会被
        // ipcMain.handle 外层转成错误体对象，渲染层只能显示兜底文案而丢失原因。
        console.error(`[${action}] 意见箱上报失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:addConversationLog": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      try {
        await feedbackReport.writeFeedbackConversationLog({
          stagingDir: feedbackReport.feedbackStagingDirPath(paths.userDataDir, String(payload?.requestId ?? "")),
          sessionId: String(payload?.sessionId ?? ""),
          content: String(payload?.content ?? ""),
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        // 非预期错误（如 fs ENOENT）也按结构化失败透传：原样 throw 会被
        // ipcMain.handle 外层转成错误体对象，渲染层只能显示兜底文案而丢失原因。
        console.error(`[${action}] 意见箱上报失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:addPermissionDecisions": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      try {
        await feedbackReport.writeFeedbackPermissionDecisions({
          stagingDir: feedbackReport.feedbackStagingDirPath(paths.userDataDir, String(payload?.requestId ?? "")),
          sessionId: String(payload?.sessionId ?? ""),
          decisions: Array.isArray(payload?.decisions) ? payload.decisions : [],
          mode: payload?.mode,
          modeChangedAt: payload?.modeChangedAt,
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        console.error(`[${action}] 意见箱上报失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:addExceptionContext": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      try {
        await feedbackReport.writeFeedbackExceptionContext({
          stagingDir: feedbackReport.feedbackStagingDirPath(paths.userDataDir, String(payload?.requestId ?? "")),
          context: payload?.context,
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        console.error(`[${action}] 意见箱上报失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:addImage": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      try {
        await feedbackReport.writeFeedbackImage({
          stagingDir: feedbackReport.feedbackStagingDirPath(paths.userDataDir, String(payload?.requestId ?? "")),
          name: String(payload?.name ?? ""),
          bytes: payload?.bytes,
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        console.error(`[${action}] 图片暂存失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:submit": {
      const paths = feedbackReportPaths();
      if (!paths.userDataDir) return { ok: false, error: "用户数据目录不可用" };
      const requestId = String(payload?.requestId ?? "").trim();
      const mode = payload?.mode === "desktop" ? "desktop" : "upload";
      const submitUrl = mode === "upload" ? feedbackSubmitUrl() : null;
      if (mode === "upload" && !submitUrl) {
        return { ok: false, code: "not_configured", error: "意见提交接口未配置（缺少 MOBILEWORK_CLOUD_WEB_ORIGIN / CMCC_BASE）" };
      }
      try {
        const [identity, authorization] = mode === "upload"
          ? await Promise.all([resolveReportingIdentity(), resolveReportAuthorization()])
          : [null, null];
        return await feedbackReport.submitFeedbackReport({
          requestId,
          mode,
          content: String(payload?.content ?? ""),
          includeRuntimeLogs: payload?.includeRuntimeLogs !== false,
          includeConversationLogs: payload?.includeConversationLogs === true,
          // 任务级意见上报显式传 PROBLEM；设置页不传 → 主进程按勾选派生（LOG/PROBLEM）
          feedbackType:
            payload?.feedbackType === "LOG" || payload?.feedbackType === "PROBLEM"
              ? payload.feedbackType
              : undefined,
          userDataDir: paths.userDataDir,
          desktopDir: paths.desktopDir,
          logDirs: paths.logDirs,
          productVersion: readProductVersionSync() ?? "",
          systemName: feedbackReport.resolveReportSystemName(),
          identity,
          authorization,
          submitUrl,
          // 需求 4.4 范围内反馈上报走域名 + HTTPS：带随包内部根证书的 undici fetch。
          fetchImpl: /** @type {Parameters<typeof feedbackReport.submitFeedbackReport>[0]["fetchImpl"]} */ (cloudFetch),
          onProgress: (phase) => sender?.send?.("mobilework:feedback-report:progress", { requestId, phase }),
        });
      } catch (error) {
        if (error instanceof feedbackReport.FeedbackReportError) {
          return { ok: false, code: error.code, error: error.message };
        }
        // 非预期错误（如 fs ENOENT）也按结构化失败透传：原样 throw 会被
        // ipcMain.handle 外层转成错误体对象，渲染层只能显示兜底文案而丢失原因。
        console.error(`[${action}] 意见箱上报失败:`, error);
        return {
          ok: false,
          code: "unexpected",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case "feedback:report:cancel":
      return { ok: true, cancelled: feedbackReport.cancelFeedbackReport(String(payload?.requestId ?? "")) };

    // ---- 灵犀知识库（登录 HTTP + 数据 MCP，均在主进程；密钥/token 不出主进程）----
    // 全部返回结构化结果 { ok: true, ... } | { ok: false, error: { code, message, isRetryable } }。
    case "lingxi:config":
      return lingxiKb.getLingxiConfig();
    // 授权只在用户确认后由渲染层显式发起；数据动作从不自动登录。
    case "lingxi:authStatus":
      return lingxiKb.getLingxiAuthStatus();
    case "lingxi:authorize":
      return lingxiKb.authorizeLingxi();
    case "lingxi:listKnowledge":
      return lingxiKb.listKnowledge(payload);
    case "lingxi:retrieve":
      return lingxiKb.retrieve(payload);
    case "lingxi:getChatReference":
      return lingxiKb.getChatReference(payload);

    default:
      if (digitalEmployeeDispatch.canHandle(action)) {
        return await digitalEmployeeDispatch.handle(action, payload, sender);
      }
      throw new Error(`Unknown mobilework action: ${action}`);
  }
}

/**
 * Same dispatch path as `mobilework:invoke`, for hosts that cannot register
 * ipcMain (e.g. work-team personal BrowserView embed).
 */
export async function invokeMobileWorkAction(action, payload = {}, context, sender = null) {
  try {
    // `context === undefined` skips identity gating (see store.runWithExecutionIdentity).
    // Do NOT default context to null — null is treated as a stale identity.
    const invoke = () => store.runWithExecutionIdentity(context, () => runWithSessionTraceContext(payload, () =>
      dispatch(action, payload, sender)));
    const localFiles = action.startsWith("expertManager:") || action.startsWith("myExperts:") || action.startsWith("experts:") || (EXTENSION_ENGINE_ACTIONS.has(action)
      && action !== "engine:registerConnector" && action !== "engine:removeConnector");
    const result = localFiles
      ? await store.withIdentityFileGroup(context?.expectedIdentity ?? store.captureExecutionIdentity(), () => runInSkillFileScope(invoke))
      : await invoke();
    if (context?.expectedIdentity) store.assertExecutionIdentityCurrent(context.expectedIdentity);
    const normalized = isExtensionAction(action)
      ? normalizeMobileWorkExtensionFailure(result, extensionFallbackCauseCode(action))
      : result;
    return normalizeMobileWorkIpcResult(normalized, { causeCode: action });
  } catch (error) {
    const failure = {
      ok: false,
      error,
    };
    if (error && typeof error === "object") {
      if (typeof error.errorCode === "string") failure.errorCode = error.errorCode;
      if (typeof error.recoveryPath === "string") failure.recoveryPath = error.recoveryPath;
      if (typeof error.assetApiCode === "number") failure.assetApiCode = error.assetApiCode;
    }
    if (isExtensionAction(action)) {
      const normalized = normalizeMobileWorkExtensionFailure(
        failure,
        extensionFallbackCauseCode(action),
      );
      return normalizeMobileWorkIpcResult(normalized, { causeCode: action });
    }
    return {
      ...failure,
      error: createMobileWorkIpcErrorBody(error, { causeCode: action }),
    };
  }
}

export function registerMobileWorkIpc(ipcMain, options = {}) {
  restartSecureStorage = options.restartSecureStorage ?? null;
  // 权限审计保留期清理（按天分文件，30 天）：启动时一次，失败不影响启动。
  try {
    const { app } = createRequire(import.meta.url)("electron");
    void permissionAudit
      .prunePermissionAuditFiles({ userDataDir: app.getPath("userData") })
      .catch(() => {});
  } catch {
    // 非 electron 环境（单测直载）跳过。
  }
  promptEnhancement = options.promptEnhancement ?? null;
  listNativeModelCatalog = options.listNativeModelCatalog ?? (async () => []);
  if (typeof options.listLocalWorkspacePaths === "function") {
    listLocalWorkspacePaths = options.listLocalWorkspacePaths;
  }
  if (options.shell && typeof options.shell.openPath === "function") {
    desktopShell = options.shell;
  }
  legacyAgentSkillsDir = typeof options.legacyAgentSkillsDir === "string"
    ? options.legacyAgentSkillsDir.trim() || null
    : null;
  beforeAuthLogout = typeof options.beforeAuthLogout === "function"
    ? options.beforeAuthLogout
    : async () => undefined;
  afterAuthLogout = typeof options.afterAuthLogout === "function"
    ? options.afterAuthLogout
    : async () => undefined;
  hiddenExpertIds = Array.isArray(options.hiddenExpertIds)
    ? options.hiddenExpertIds.filter((id) => typeof id === "string" && id.trim())
    : RETIRED_EXPERT_IDS;
  // 每次注册都按本次装配重置，避免上一次注册（测试/多窗口）的实现残留。
  modelPolicy = options.modelPolicy && typeof options.modelPolicy.prepareSession === "function"
    ? options.modelPolicy
    : null;
  pathAccess = options.pathAccess && typeof options.pathAccess.authorize === "function"
    ? options.pathAccess
    : null;
  feedbackDesktopDir = typeof options.desktopDir === "string" ? options.desktopDir.trim() : "";
  ipcMain.handle("mobilework:invoke", async (event, action, payload, context) => {
    // 统一会话 trace 上下文：payload.sessionId（真实 `ses_…`）时把整次 IPC dispatch
    // 放进会话 trace 作用域，出站点经 traced-fetch 自动继承父 traceparent 与
    // session.id 属性；不是会话的 payload（登录/账户页/new-task 占位）保持 root。
    return invokeMobileWorkAction(action, payload, context, event?.sender ?? null);
  });
}
