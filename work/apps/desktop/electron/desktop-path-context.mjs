import path from "node:path";
import { accountModelsPath } from "./account-model-path.mjs";

import {
  MOBILEWORK_ENGINE_CONFIG_DIR_NAME,
  MOBILEWORK_EXPERTS_DIR_NAME,
  OFFICIAL_PROVIDERS_FILE,
  OFFICIAL_PROVIDERS_PATH_ENV,
  REPORT_TOKEN_FILE,
} from "@openwork/mobilework-paths";

import appIdentity from "./app-identity.cjs";

function requiredPath(value, name) {
  const resolved = String(value ?? "").trim();
  if (!resolved) throw new Error(`${name} is required`);
  if (!path.isAbsolute(resolved)) throw new Error(`${name} must be absolute`);
  return resolved;
}

/** dev 虚拟 home 需补建的标准 shell 子目录名（各平台事实标准名，全平台同名）。 */
const MANAGED_HOME_SHELL_DIR_NAMES = ["Desktop", "Documents", "Downloads"];

/**
 * Resolve every desktop-owned user/runtime path once, before dev mode redirects
 * process.env.HOME. Consumers receive absolute paths and must not reinterpret
 * HOME on their side.
 *
 * `dataDirName` / `defaultWorkspaceName` 的缺省值只服务于工具与测试；生产链路必须由
 * `main.mjs` 传入 `APP_IDENTITY` 的对应值，身份的唯一事实来源是 `app-identity.cjs`。
 *
 * @param {{
 *   systemHomeDir: string,
 *   userDataDir: string,
 *   dev?: boolean,
 *   dataDirName?: string,
 *   defaultWorkspaceName?: string,
 * }} options
 */
export function createDesktopPathContext({
  systemHomeDir,
  userDataDir,
  dev,
  dataDirName = dev ? appIdentity.DEV_IDENTITY.dataDirName : appIdentity.PROD_IDENTITY.dataDirName,
  defaultWorkspaceName = dev ? appIdentity.DEV_IDENTITY.defaultWorkspaceName : appIdentity.PROD_IDENTITY.defaultWorkspaceName,
}) {
  const systemHome = requiredPath(systemHomeDir, "systemHomeDir");
  const electronUserData = requiredPath(userDataDir, "userDataDir");
  const fallbackIdentity = dev ? appIdentity.DEV_IDENTITY : appIdentity.PROD_IDENTITY;
  const rootName = String(dataDirName ?? "").trim() || fallbackIdentity.dataDirName;
  const workspaceName = String(defaultWorkspaceName ?? "").trim() || fallbackIdentity.defaultWorkspaceName;
  const persistentRootDir = path.join(systemHome, rootName);
  const runtimeRootDir = dev
    ? path.join(electronUserData, "mobilework-dev-data")
    : null;
  const runtimeHomeDir = runtimeRootDir
    ? path.join(runtimeRootDir, "home")
    : systemHome;
  // dev 的运行数据根同样跟随身份目录名（虚拟 home/cmcc/.mobilework_dev），不再固定
  // 用路径包的默认 `.mobilework`——否则子进程经 MOBILEWORK_DIR_NAME 推导出的根会分叉。
  const runtimeDataRoot = path.join(runtimeHomeDir, rootName);
  const runtimeXdg = runtimeRootDir
    ? {
        xdgConfigHome: path.join(runtimeRootDir, "xdg", "config"),
        xdgDataHome: path.join(runtimeRootDir, "xdg", "data"),
        xdgCacheHome: path.join(runtimeRootDir, "xdg", "cache"),
        xdgStateHome: path.join(runtimeRootDir, "xdg", "state"),
        opencodeConfigDir: path.join(runtimeRootDir, MOBILEWORK_ENGINE_CONFIG_DIR_NAME),
      }
    : {
        xdgConfigHome: path.join(persistentRootDir, "xdg", "config"),
        xdgDataHome: path.join(persistentRootDir, "xdg", "data"),
        xdgCacheHome: path.join(persistentRootDir, "xdg", "cache"),
        xdgStateHome: path.join(persistentRootDir, "xdg", "state"),
        opencodeConfigDir: path.join(persistentRootDir, MOBILEWORK_ENGINE_CONFIG_DIR_NAME),
      };

  const persistent = Object.freeze({
    rootDir: persistentRootDir,
    dataDirName: rootName,
    get modelsJsonPath() { return accountModelsPath(persistentRootDir); },
    sessionJsonPath: path.join(persistentRootDir, "session.json"),
    currentAccountJsonPath: path.join(persistentRootDir, "current-account.json"),
    reportTokenPath: path.join(persistentRootDir, REPORT_TOKEN_FILE),
    // 网关官方模型 provider id 的交接文件（store 写、上报插件读）；与 models.json
    // 同根：这份集合就是从模型列表派生的。
    officialProvidersPath: path.join(persistentRootDir, OFFICIAL_PROVIDERS_FILE),
    // 本机设备标识（UUID v4，首用生成原子落盘）：用于 OTA 升级上报
    //（check-update / download/report），全平台「设备」口径统一。
    deviceIdPath: path.join(persistentRootDir, "config", "device-id.json"),
    // 已移除手机远控的历史设置路径。为保持共享路径契约稳定暂留，
    // 确认无外部消费者后删除；本轮不读取、清理或迁移对应文件。
    remoteControlSettingsPath: path.join(persistentRootDir, "config", "remote-control-settings.json"),
    mcpProxyRegistryPath: path.join(persistentRootDir, "mcp-proxy-registry.json"),
    // MCP connector 全局注册表(机器级,与 experts/skills 同级)。区别于上面的
    // mcp-proxy-registry.json:那是签名代理自己的端口台账;这是工具定义+密钥+每工作区
    // 开关的单一事实源(engine.registerConnectorMcp 的写入目标)。
    mcpServersRegistryPath: path.join(persistentRootDir, "mcp-servers.json"),
    skillsDir: path.join(persistentRootDir, "skills"),
    skillsEnabledDir: path.join(persistentRootDir, "skills-enabled"),
    legacyAgentSkillsDir: path.join(systemHome, ".agents", "skills"),
    // 机器级存储父目录；路径桥须先派生账号子目录，不能直接登记为工作区。
    defaultWorkspaceDir: path.join(systemHome, workspaceName),
    defaultWorkspaceName: workspaceName,
  });
  const runtime = Object.freeze({
    rootDir: runtimeDataRoot,
    homeDir: runtimeHomeDir,
    // dev 虚拟 home 的标准 shell 子目录。Windows 把已知文件夹按
    // `%USERPROFILE%\<名>` 从进程 env 展开，系统文件对话框的「上次访问位置」
    // 也落在这些名字上；dev 重定向 USERPROFILE 后缺失会让「选择本地文件夹」
    // 等对话框报「位置不可用」（fix-record 2026-10-17-windows-dev-home-folder-dialog）。
    // 打包态不重定向 HOME，列表恒为空——真实 home 永不由这里补建目录。
    managedHomeShellDirs: runtimeRootDir
      ? MANAGED_HOME_SHELL_DIR_NAMES.map((name) => path.join(runtimeHomeDir, name))
      : [],
    ...runtimeXdg,
    // 专家源包跟运行时数据根：dev 落虚拟 home/cmcc/.mobilework_dev，打包 UAT 落
    // ~/cmcc/.mobilework_uat。不能用 persistent.rootDir——dev 的 persistent 是真实
    // home，用它会把开发态数据写进当前渠道的持久根。
    expertsDir: path.join(runtimeDataRoot, MOBILEWORK_EXPERTS_DIR_NAME),
    venusguardDir: path.join(runtimeDataRoot, "venusguard"),
    modelProxyPortPath: path.join(runtimeDataRoot, "model-proxy-port"),
    // 遥测跨进程交换目录：只放 trace registry 这类机器级临时文件，故意不放在运行根
    // 表层——沙箱写盘白名单登录态下只放账号根，本目录是唯一保留的共享写点
    // （见 runtime.mjs 的 MOBILEWORK_ENGINE_WRITE_DIRS）。
    telemetryDir: path.join(runtimeDataRoot, "telemetry"),
    // moma 模型 trace id registry（model-proxy 写、二开 OTEL 插件读）：主进程持有，
    // 应用启动时清空，绝对路径经 runtime.mjs 的 MW_MODEL_TRACE_REGISTRY 注入引擎。
    modelTraceRegistryPath: path.join(runtimeDataRoot, "telemetry", "model-trace-registry.ndjson"),
    // 引擎 run trace 上下文 registry（二开 OTEL 插件写、maf-shield 读）：主进程持有并
    // 在启动时清空，绝对路径经 runtime.mjs 的 MW_ENGINE_TRACE_REGISTRY 注入引擎。
    engineTraceRegistryPath: path.join(runtimeDataRoot, "telemetry", "engine-trace-registry.ndjson"),
    legacyMcpProxyRegistryPath: path.join(runtimeDataRoot, "mcp-proxy-registry.json"),
    // 已移除手机远控的历史运行与诊断路径。为保持共享路径契约稳定暂留，
    // 确认无外部消费者后删除；本轮不读取、清理或迁移对应目录。
    remoteControlDir: path.join(runtimeDataRoot, "remote-control"),
    remoteControlDiagnosticsDir: path.join(runtimeDataRoot, "remote-control", "diagnostics"),
  });

  return Object.freeze({
    systemHomeDir: systemHome,
    userDataDir: electronUserData,
    persistent,
    runtime,
  });
}

/**
 * Absolute-path host contract derived from a path context. Apply to
 * `process.env` immediately after `createDesktopPathContext` — before
 * `createRuntimeManager` — so every later `os.homedir()` / `mobileworkRoot()`
 * derivation in this process and its children lands on the same root.
 *
 * Does not set MOBILEWORK_DATA_DIR (that env is also the server audit root).
 *
 * @param {ReturnType<typeof createDesktopPathContext>} paths
 */
export function desktopPathHostEnv(paths) {
  const root = paths.persistent.rootDir;
  return Object.freeze({
    MOBILEWORK_DIR_NAME: paths.persistent.dataDirName,
    // 渠道数据根的绝对路径（= persistent.rootDir）。给无法从被重定向的 HOME / 配置目录
    // 可靠推导渠道根的引擎内插件（VenusGuard）用：优先于 HOME+目录名与配置目录正则。
    // 契约与厂商接入说明见 docs/designs/venusguard-host-root-contract.md。
    MOBILEWORK_HOST_ROOT: root,
    MOBILEWORK_WORKSPACE_STORAGE_ROOT: paths.persistent.defaultWorkspaceDir,
    MOBILEWORK_SERVER_CONFIG: path.join(root, "config", "server.json"),
    MOBILEWORK_ENV_STORE: path.join(root, "config", "env.json"),
    MOBILEWORK_EXPERTS_DIR: paths.runtime.expertsDir,
    MOBILEWORK_VENUSGUARD_DIR: paths.runtime.venusguardDir,
    MOBILEWORK_SKILLS_DIR: paths.persistent.skillsDir,
    MOBILEWORK_SKILLS_ENABLED_DIR: paths.persistent.skillsEnabledDir,
    MOBILEWORK_SESSION_PATH: paths.persistent.sessionJsonPath,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: paths.persistent.currentAccountJsonPath,
    MOBILEWORK_REPORT_TOKEN_PATH: paths.persistent.reportTokenPath,
    // read-image 等引擎内插件经本地签名代理访问网关模型，调用时实时读端口文件
    // （代理端口可能漂移，见 fix-record 2026-08-17），不随 env 快照钉死。
    MOBILEWORK_MODEL_PROXY_PORT_PATH: paths.runtime.modelProxyPortPath,
    // 上报插件按网关官方模型判 modelSource：文件由 store 刷新目录后原子写，
    // 插件只读 env 给的绝对路径，不自行推导数据根（dev 虚拟 home 与持久根不同）。
    [OFFICIAL_PROVIDERS_PATH_ENV]: paths.persistent.officialProvidersPath,
  });
}
