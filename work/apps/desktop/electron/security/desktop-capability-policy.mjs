/**
 * 桌面壳高危能力的路径 / 出网策略（安全整改 #60，纯函数 + 注入式确认）。
 *
 * 背景：主窗口是 Electron 的完全信任域，preload 把系统打开、任意写、主进程代发请求
 * 等能力整体暴露给渲染层。发送方校验（security/trusted-ipc.mjs）只保证「调用来自
 * 主窗口主框架」，无法区分「用户发起」还是「渲染层内被注入的脚本发起」，因此需要在具体
 * 能力入口再做一层**主进程侧**的授权：
 *  - 只信主进程自己产生/登记过的路径（系统对话框结果、已登记工作区根、用户一次性确认）；
 *  - 高敏目标（凭据目录、shell 启动文件、自启动目录、可执行/脚本文件）无论是否登记一律拒绝；
 *  - 主进程代发请求只允许 loopback、端点 SSOT 派生 origin、已登记远程工作区 origin 等
 *    显式登记项。
 *
 * 本模块不 import electron，也不直接读写磁盘：确认弹窗、工作区列表、敏感上下文全部由
 * main.mjs 注入，便于用 node:test 覆盖纯策略。唯一的 node 依赖是 path（归一化）。
 */
import path from "node:path";

/** 需要授权判定的桌面能力（日志与用户提示共用同一份标签）。 */
export const DESKTOP_PATH_ACTION = Object.freeze({
  OPEN_PATH: "open-path",
  OPEN_DIRECTORY: "open-directory",
  REVEAL_ITEM: "reveal-item",
  TRASH: "trash",
  PREVIEW_DIRECTORY: "preview-directory",
});

/** 能力对应的用户可见动作标签（确认弹窗与日志共用）。 */
export const DESKTOP_PATH_ACTION_LABELS = Object.freeze({
  [DESKTOP_PATH_ACTION.OPEN_PATH]: "用系统程序打开",
  [DESKTOP_PATH_ACTION.OPEN_DIRECTORY]: "在文件管理器中打开",
  [DESKTOP_PATH_ACTION.REVEAL_ITEM]: "在文件夹中显示",
  [DESKTOP_PATH_ACTION.TRASH]: "移入系统回收站",
  [DESKTOP_PATH_ACTION.PREVIEW_DIRECTORY]: "提供给应用内预览读取",
});

/** 高敏后缀：系统默认处理器可能直接执行它们（脚本、安装包、应用包、快捷方式）。 */
const EXECUTABLE_SUFFIXES = new Set([
  "app", "bat", "cmd", "com", "command", "cpl", "exe", "hta", "jar", "jse", "lnk",
  "msi", "msp", "ps1", "psm1", "reg", "scr", "sh", "bash", "zsh", "vbe", "vbs",
  "wsf", "wsh",
]);

/** shell 启动文件：写入或被系统 shell 会话加载即等价命令执行。 */
const SHELL_PROFILE_BASENAMES = new Set([
  ".bash_login", ".bash_profile", ".bashrc", ".cshrc", ".kshrc", ".login",
  ".profile", ".tcshrc", ".zlogin", ".zlogout", ".zprofile", ".zshenv", ".zshrc",
]);

/** 凭据/密钥文件名（数据目录内命中即拒绝）。 */
const CREDENTIAL_BASENAMES = new Set([
  "session.json", "server.json", "tokens.json", "credentials.json", "secrets.json",
  "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "known_hosts", "authorized_keys",
  ".netrc", ".npmrc", ".pgpass",
]);

/** 归一化一个待判定的绝对路径；非绝对/空串返回 null（调用方按失败处理，不做相对路径兜底）。 */
export function normalizePolicyPath(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    if (!path.isAbsolute(trimmed)) return null;
    return path.normalize(trimmed);
  } catch {
    return null;
  }
}

function pathSeparatorsToSlash(value) {
  return value.replace(/\\/g, "/");
}

/**
 * 用于比较的路径键：去掉结尾分隔符；Windows 下大小写不敏感（文件系统语义）。
 *
 * @param {string} rawPath
 * @param {string} [platform]
 */
export function comparablePathKey(rawPath, platform = process.platform) {
  const normalized = pathSeparatorsToSlash(path.normalize(String(rawPath ?? "")));
  const withoutTrailing = normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
  return platform === "win32" ? withoutTrailing.toLowerCase() : withoutTrailing;
}

/**
 * target 是否落在 root 之内（含 root 自身）。两者都必须是绝对路径。
 *
 * @param {string} target
 * @param {string} root
 * @param {string} [platform]
 * @returns {boolean}
 */
export function isPathInsideRoot(target, root, platform = process.platform) {
  if (typeof target !== "string" || typeof root !== "string") return false;
  const targetKey = comparablePathKey(target, platform);
  const rootKey = comparablePathKey(root, platform);
  if (!rootKey) return false;
  if (targetKey === rootKey) return true;
  return targetKey.startsWith(rootKey.endsWith("/") ? rootKey : `${rootKey}/`);
}

/**
 * target 是否落在任一 root 之内。roots 元素可以是字符串或带 path 字段的对象。
 *
 * @param {string} target
 * @param {Array<string|{path?: string}>} roots
 * @param {string} [platform]
 * @returns {boolean}
 */
export function isPathInsideAnyRoot(target, roots, platform = process.platform) {
  const list = Array.isArray(roots) ? roots : [];
  return list.some((root) => {
    const value = typeof root === "string" ? root : root?.path;
    return typeof value === "string" && value.trim() ? isPathInsideRoot(target, value, platform) : false;
  });
}

/**
 * 高敏目标判定：返回原因码（null = 不敏感）。**无论路径是否登记，命中即拒绝**。
 *
 * @param {string} targetPath
 * @param {{ platform?: string, dataRoots?: string[] }} [context]
 * @returns {string|null}
 */
export function sensitivePathReason(targetPath, context = {}) {
  const platform = context.platform ?? process.platform;
  const normalized = normalizePolicyPath(targetPath);
  if (!normalized) return "path_not_absolute";
  const slashed = pathSeparatorsToSlash(normalized);
  const lower = slashed.toLowerCase();
  const segments = lower.split("/").filter(Boolean);
  const basename = segments.length > 0 ? segments[segments.length - 1] : "";

  if (segments.includes(".ssh")) return "sensitive_ssh";
  if (segments.includes(".gnupg")) return "sensitive_gnupg";
  if (segments.includes(".aws") && segments.includes("credentials")) return "sensitive_cloud_credentials";
  if (segments.includes(".kube") && basename === "config") return "sensitive_cloud_credentials";
  if (basename === "config" && segments.includes(".docker")) return "sensitive_cloud_credentials";

  if (SHELL_PROFILE_BASENAMES.has(basename)) return "sensitive_shell_profile";

  if (
    lower.includes("/launchagents/")
    || lower.includes("/launchdaemons/")
    || lower.includes("/start menu/programs/startup/")
    || lower.includes("/.config/autostart/")
    || lower.includes("/etc/xdg/autostart/")
    || lower.includes("/systemd/user/")
    || lower.includes("/etc/systemd/system/")
  ) {
    return "sensitive_autostart";
  }

  const suffix = basename.includes(".") ? basename.slice(basename.lastIndexOf(".") + 1) : "";
  if (suffix && EXECUTABLE_SUFFIXES.has(suffix)) return "sensitive_executable";

  const dataRoots = Array.isArray(context.dataRoots) ? context.dataRoots : [];
  if (dataRoots.some((root) => typeof root === "string" && root.trim() && isPathInsideRoot(normalized, root, platform))) {
    if (CREDENTIAL_BASENAMES.has(basename)) return "sensitive_credential";
    if (basename.startsWith(".env")) return "sensitive_credential";
    if (suffix === "pem" || suffix === "key" || suffix === "p12" || suffix === "pfx") return "sensitive_credential";
  }

  return null;
}

/** 一次性路径凭据（saveFile 对话框 → saveFileBytes 落盘）：一次性消费 + TTL。 */
export function createOneShotPathGrants({ ttlMs = 5 * 60_000, now = () => Date.now() } = {}) {
  /** @type {Map<string, number>} key → expiresAt */
  const grants = new Map();

  function prune() {
    const current = now();
    for (const [key, expiresAt] of grants) {
      if (expiresAt <= current) grants.delete(key);
    }
  }

  return {
    /** 登记由主进程对话框签发的一次性写入路径；返回归一化路径（非法返回 null）。 */
    grant(rawPath) {
      const normalized = normalizePolicyPath(rawPath);
      if (!normalized) return null;
      prune();
      grants.set(comparablePathKey(normalized), now() + ttlMs);
      return normalized;
    },
    /** 消费一次性凭据；未登记/过期/路径不合法一律 false。 */
    consume(rawPath) {
      const normalized = normalizePolicyPath(rawPath);
      if (!normalized) return false;
      prune();
      const key = comparablePathKey(normalized);
      if (!grants.has(key)) return false;
      grants.delete(key);
      return true;
    },
    /** 测试与诊断用：当前未过期凭据数。 */
    size() {
      prune();
      return grants.size;
    },
  };
}

/**
 * 路径访问授权经纪人：工作区内直接放行；用户在系统对话框里选过的路径直接放行（本会话）；
 * 其余路径弹一次原生确认（按「动作 + 路径」缓存本会话决定）。高敏目标在确认之前硬拒绝。
 *
 * @param {{
 *   getWorkspaceRoots: () => Promise<Array<string|{path?: string}>>,
 *   confirm: (request: { action: string, targetPath: string, label: string }) => Promise<boolean>,
 *   getSensitiveContext?: () => { platform?: string, dataRoots?: string[] },
 *   log?: (level: string, message: string) => void,
 * }} options
 */
export function createPathAccessBroker(options) {
  const { getWorkspaceRoots, confirm, getSensitiveContext, log } = options ?? {};
  if (typeof getWorkspaceRoots !== "function") throw new TypeError("getWorkspaceRoots must be a function");
  if (typeof confirm !== "function") throw new TypeError("confirm must be a function");
  const warnLog = typeof log === "function" ? log : null;
  /** @param {string} level @param {string} message */
  const logLine = (level, message) => {
    if (warnLog) warnLog(level, message);
  };
  const contextProvider = typeof getSensitiveContext === "function" ? getSensitiveContext : null;
  /** @returns {{ platform?: string, dataRoots?: string[] }} */
  const readSensitiveContext = () => {
    const value = contextProvider ? contextProvider() : null;
    return value && typeof value === "object" ? value : {};
  };

  /** 系统对话框选过的路径（本会话内视为用户已授权）。 */
  const userSelected = new Set();
  /** 「动作 + 路径」→ 本会话已确认。 */
  const confirmed = new Set();

  function rememberUserSelectedPaths(rawPaths) {
    const list = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
    for (const rawPath of list) {
      const normalized = normalizePolicyPath(rawPath);
      if (normalized) userSelected.add(comparablePathKey(normalized));
    }
  }

  /**
   * @param {string} action
   * @param {string} reason
   * @param {string|null} targetPath
   * @returns {{ ok: false, reason: string }}
   */
  function deny(action, reason, targetPath) {
    logLine("warn", `[security] 拒绝桌面能力 action=${action} reason=${reason} target=${targetPath ?? "(invalid)"}`);
    return { ok: false, reason };
  }

  return {
    rememberUserSelectedPaths,
    /**
     * @param {{ action: string, targetPath: string }} request
     * @returns {Promise<{ ok: true, path: string, confirmed?: boolean } | { ok: false, reason: string }>}
     */
    async authorize({ action, targetPath }) {
      const normalized = normalizePolicyPath(targetPath);
      if (!normalized) return deny(action, "path_not_absolute", null);

      const context = readSensitiveContext();
      const sensitive = sensitivePathReason(normalized, context);
      if (sensitive) return deny(action, sensitive, normalized);

      const key = comparablePathKey(normalized, context.platform ?? process.platform);
      if (userSelected.has(key)) return { ok: true, path: normalized };

      let roots = [];
      try {
        roots = (await getWorkspaceRoots()) ?? [];
      } catch {
        roots = [];
      }
      if (isPathInsideAnyRoot(normalized, roots, context.platform ?? process.platform)) {
        return { ok: true, path: normalized };
      }

      const confirmKey = `${action}\u0000${key}`;
      if (confirmed.has(confirmKey)) return { ok: true, path: normalized };

      const label = DESKTOP_PATH_ACTION_LABELS[action] ?? "访问";
      const allowed = await confirm({ action, targetPath: normalized, label });
      if (allowed !== true) return deny(action, "user_denied", normalized);
      confirmed.add(confirmKey);
      return { ok: true, path: normalized, confirmed: true };
    },
  };
}

/** 解析绝对 http(s) URL 的 origin；协议/URL 非法或带凭据时返回 null。 */
export function normalizeHttpOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** loopback origin（本机服务，端口可变）。 */
export function isLoopbackOrigin(origin) {
  try {
    const { hostname } = new URL(origin);
    const host = hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * 主进程代发请求的出网允许表：loopback + 登记的 origin（端点派生 / 已登记远程工作区 /
 * 显式登记项）。未登记 origin 拒绝——防止渲染层被注入的脚本借主进程网络栈外传数据或探测内网。
 *
 * @param {{ getAllowedOrigins: () => (string[]|Promise<string[]>) }} options
 */
export function createFetchOriginPolicy(options) {
  const { getAllowedOrigins } = options ?? {};
  if (typeof getAllowedOrigins !== "function") throw new TypeError("getAllowedOrigins must be a function");
  return {
    /**
     * @param {string} rawUrl
     * @returns {Promise<{ ok: true, origin: string } | { ok: false, reason: string, origin?: string }>}
     */
    async check(rawUrl) {
      if (typeof rawUrl !== "string" || !rawUrl.trim()) return { ok: false, reason: "url_required" };
      const origin = normalizeHttpOrigin(rawUrl);
      if (!origin) return { ok: false, reason: "protocol_not_allowed" };
      if (isLoopbackOrigin(origin)) return { ok: true, origin };
      let allowed = [];
      try {
        allowed = (await getAllowedOrigins()) ?? [];
      } catch {
        allowed = [];
      }
      const allowedOrigins = new Set(
        allowed
          .map((value) => normalizeHttpOrigin(value))
          .filter((value) => typeof value === "string"),
      );
      if (allowedOrigins.has(origin)) return { ok: true, origin };
      return { ok: false, reason: "origin_not_allowed", origin };
    },
  };
}
