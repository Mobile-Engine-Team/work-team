/**
 * shell 风险分级 —— 语义层：把一条命令判成低 / 中 / 高三级，并给出影响文案槽位。
 *
 * 判定入口只有一个：`classifyShellCommand`。**fail-closed**：解析不了、拿不准、
 * 没收录，一律判高 —— 出错方向永远是「多问一次」，不是「漏放一个」
 * （与 bash-auto-allow 同一条纪律）。
 *
 * 三级与系统行为的对应（SRS 4.1.3）：
 * - 低：不弹窗，走 permission-auto-resolver 的后台 reply once（会话流照常留痕）；
 * - 中：弹窗，不带风险徽章，带影响文案；
 * - 高：弹窗，带「高风险」徽章，带影响文案。
 *
 * 定级口径（与 SRS 4.1.3 三维模型一致，跨平台同语义同级）：
 * 动到空间外 / 需要管理员权限 / 结果不可逆 / 数据离开本机 / 行为不可预知 → 高；
 * 空间内可再生产的覆盖、占用或中断本机进程与端口 → 中；联网下载落盘到空间内 → 低；
 * 只读、空间内新增且删除即还原 → 低。
 *
 * 只读一档委托 `bash-auto-allow`（唯一事实源，含正向参数白名单与防伪装扫描）；
 * 命令词与路径类别表在 `shell-risk-rules`；文案渲染在 `shell-impact`。
 */

import {
  isSafeReadOnlyCommand,
  normalizeCommandWord,
  PATH_CHANGING_COMMANDS,
  scanCommand,
  type ScanRefusal,
} from "./bash-auto-allow";
import {
  ARCHIVE_CREATE_COMMANDS,
  CHMOD_COMMAND,
  CREATE_COMMANDS,
  CREDENTIAL_PATH_EXTENSIONS,
  CREDENTIAL_PATH_PATTERNS,
  CREDENTIAL_PATH_SEGMENTS,
  DELETE_COMMANDS,
  DEPENDENCY_RULES,
  DISK_COMMANDS,
  DOWNLOAD_COMMANDS,
  DOWNLOAD_WRITE_ARG_PREFIXES,
  EGRESS_ARG_PREFIXES,
  EGRESS_COMMANDS,
  EXTRACT_COMMANDS,
  GLOBAL_INSTALL_ARG_HINTS,
  INTERPRETER_COMMANDS,
  INTERPRETER_MODULE_RULES,
  APP_ATTR_COMMANDS,
  KEYCHAIN_CREDENTIAL_COMMANDS,
  LAUNCH_APP_COMMANDS,
  MOUNT_VOLUME_COMMANDS,
  POWERSHELL_OVERWRITE_COMMANDS,
  OVERWRITE_COMMANDS,
  POWER_COMMANDS,
  PRIVILEGE_ARG_HINTS,
  PRIVILEGE_COMMANDS,
  PROCESS_COMMANDS,
  PROCESS_INTERRUPT_HIGH_COMMANDS,
  OWNERSHIP_CHANGE_COMMANDS,
  SCRIPT_FILE_INTERPRETERS,
  SLASH_FLAG_COMMANDS,
  SECRET_ENV_NAME_HINTS,
  SYSTEM_COMMAND_RULES,
} from "./shell-risk-rules";
import {
  classifyPathLocation,
  isWorkspacePattern,
  personalFolderRef,
  type PathLocation,
  type PersonalFolderKind,
} from "./workspace-path-boundary";

export type ShellRiskLevel = "low" | "medium" | "high";

/**
 * 命中原因。既进单测断言，也进影响文案选择 —— 不直接进 UI 主文案
 * （用户看到的是 shell-impact 渲染出的人话）。
 */
export type ShellRiskReason =
  | "read_only"
  | "workspace_create"
  | "workspace_overwrite"
  | "workspace_delete"
  | "outside_destructive"
  | "outside_write"
  | "credential_read"
  | "privilege"
  | "egress"
  | "download_execute"
  | "download_write"
  | "network_probe"
  | "script_execute"
  | "system_change"
  | "permission_change"
  | "dependency_install"
  | "process_port"
  | "unparsed"
  | "unknown";

/** 影响文案的句式类别：路径类走 T1 模板，其余走各自定式（见 shell-impact）。 */
export type ShellImpactKind =
  | "path"
  | "script"
  | "remote_script"
  | "credential"
  | "process"
  | "launch_app"
  | "mount_volume"
  | "app_attr"
  | "permission"
  | "system"
  | "disk"
  | "privilege"
  | "egress"
  | "download"
  | "network"
  | "unknown";

export type ShellImpactAction = "delete" | "overwrite" | "rewrite" | "create" | "read";

export type ShellImpactObject =
  | "all_files"
  | "named_file"
  | "named_folder"
  | "folders"
  | "env"
  | "registry"
  | "unknown";

export type ShellImpact = {
  kind: ShellImpactKind;
  action?: ShellImpactAction;
  location?: PathLocation;
  /** 位置是个人文件夹时的具体类别（`~/下载/x` → downloads）：文案点名真实文件夹，不用示例原话。 */
  locationFolder?: PersonalFolderKind;
  /** 磁盘上的本地化原名（`视频` / `影片`）：有就照抄，各平台的叫法都准。 */
  locationFolderName?: string;
  object?: ShellImpactObject;
  /** 对象具名时的名字（文件名 / 目录名 / 脚本名）。 */
  objectName?: string;
  /** 归属说明二选一：改动是否都在当前空间内。 */
  insideWorkspace: boolean;
};

export type ShellRiskAssessment = {
  level: ShellRiskLevel;
  reason: ShellRiskReason;
  impact: ShellImpact;
};

export type ShellRiskContext = {
  /** 当前会话工作区根；拿不到时按「证明不了在空间内」保守处理。 */
  workspaceRoot?: string | null;
};

/** 复合命令段数上限：超过就不逐段分析了（与只读判定同一量级）。 */
const MAX_SEGMENTS = 50;

/** 复制/移动类：目标已存在即覆盖，空间内判中、出空间判高。 */
const COPY_LIKE_COMMANDS = new Set([
  "cp",
  "copy",
  "copy-item",
  "mv",
  "move",
  "move-item",
  "robocopy",
  "rsync",
  "install",
]);

/** 能把文件内容读出本机或送给外部的命令（「凭据读取判高」只对它们生效）。 */
const CREDENTIAL_EXPOSING_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "type",
  "grep",
  "rg",
  "awk",
  "strings",
  "od",
  "xxd",
  "hexdump",
  "base64",
  "get-content",
  "select-string",
  "get-item",
  "get-itemproperty",
  "printenv",
  "env",
  "cp",
  "copy",
  "copy-item",
  "mv",
  "move",
  "move-item",
  "tar",
  "zip",
  "compress-archive",
  "scp",
  "sftp",
  "rsync",
  "ssh",
  "curl",
  "wget",
  "invoke-webrequest",
  "iwr",
]);

/** 递归或放宽权限的模式位（`chmod -R`、`chmod 777`）判高；`chmod +x` 判低。 */
const PERMISSIVE_CHMOD_MODES = new Set(["777", "0777", "666", "0666", "000", "0000", "7777"]);

/**
 * 权限 / 归属 / 属性变更命令的位置参数里，模式位与属性开关不是目标路径：
 * `777` / `u+x` / `+r`。不剥掉它们会把模式位当成目标，影响文案跟着说错。
 */
const PERMISSION_MODE_PATTERN = /^(?:[0-7]{3,4}|(?:[ugoa]*[-+=][rwxXstugo]*)+|[+-][a-z]+)$/i;

/** `Users:(F)` / `Everyone:F` 这类授权对象（含 `:` 且不含路径分隔符），不是目标路径。 */
const PERMISSION_PRINCIPAL_PATTERN = /^[^\\/]*:[^\\/]*$/;

const LEVEL_WEIGHT: Record<ShellRiskLevel, number> = { low: 0, medium: 1, high: 2 };

function unknownImpact(reason: ShellRiskReason, insideWorkspace = false): ShellImpact {
  switch (reason) {
    case "script_execute":
      return { kind: "script", insideWorkspace };
    case "download_execute":
      return { kind: "remote_script", insideWorkspace };
    case "credential_read":
      return { kind: "credential", insideWorkspace };
    case "process_port":
      return { kind: "process", insideWorkspace };
    case "system_change":
      return { kind: "system", insideWorkspace };
    case "privilege":
      return { kind: "privilege", insideWorkspace };
    case "egress":
      return { kind: "egress", insideWorkspace };
    case "download_write":
      return { kind: "download", insideWorkspace };
    case "network_probe":
      return { kind: "network", insideWorkspace };
    default:
      return { kind: "unknown", insideWorkspace };
  }
}

function assessment(
  level: ShellRiskLevel,
  reason: ShellRiskReason,
  impact: ShellImpact,
): ShellRiskAssessment {
  return { level, reason, impact };
}

/**
 * 位置参数（路径类命令的目标）。只排除 flag 形态：`-x` / `--flag`。
 * **不排除 `/` 开头** —— POSIX 绝对路径（`/var/log`、`/dev/sda`）就是靠它表达，
 * 早期版本把 `/` 当 Windows slash-flag 排除，会让 `rm -rf /var/log` 的位置槽位
 * 错报成「当前空间文件夹」（影响文案直接错给用户看）。
 */
function positionals(command: string, args: string[]): string[] {
  return args.filter((arg) => {
    if (arg.startsWith("-") && arg !== "-") return false;
    // Windows 原生命令的 `/x` 是开关（`del /s`、`taskkill /PID`），不是 POSIX 绝对路径。
    if (SLASH_FLAG_COMMANDS.has(command) && /^\/[a-z?]/i.test(arg) && !arg.slice(1).includes("/")) {
      return false;
    }
    return true;
  });
}

function firstPositional(command: string, args: string[]): string | null {
  return positionals(command, args)[0] ?? null;
}

function hasArgValue(args: string[], value: string): boolean {
  return args.some((arg) => arg.toLowerCase() === value);
}

function hasArgPrefix(args: string[], prefixes: string[]): boolean {
  return args.some((arg) => {
    const lower = arg.toLowerCase();
    return prefixes.some((prefix) => lower === prefix || lower.startsWith(`${prefix}=`));
  });
}

/** 文件名（去掉目录部分，两个平台的斜杠都认）。 */
function baseName(path: string): string {
  // 目录写法（`src/`、`~/Downloads/`）先去掉结尾斜杠，否则名字会取成空串。
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

/** 可能承载凭据的内容型扩展名；源代码扩展名（.ts/.js/.md…）不在此列。 */
const CREDENTIAL_NAME_EXTENSIONS = new Set([
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".properties",
  ".xml",
  ".txt",
  ".env",
]);

export function isCredentialPath(rawPath: string): boolean {
  const normalized = rawPath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((segment) => CREDENTIAL_PATH_SEGMENTS.includes(segment))) return true;
  const name = segments.at(-1) ?? "";
  if (!name) return false;
  if (CREDENTIAL_PATH_PATTERNS.includes(name)) return true;
  if (name.startsWith(".env.")) return true;
  if (CREDENTIAL_PATH_EXTENSIONS.some((extension) => name.endsWith(extension))) return true;
  // 名字里带 token/secret 的文件只在「无扩展名或内容型扩展名」时算凭据：
  // `tokenizer.ts`、`my-secret-notes.md` 这类源码/文档不能被当成凭据。
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  if (extension && !CREDENTIAL_NAME_EXTENSIONS.has(extension)) return false;
  return SECRET_ENV_NAME_HINTS.some((hint) => name.includes(hint));
}

/** 路径类影响的位置槽位：位置分类 + 个人文件夹的具体名字（见 locationOf）。 */
type LocationSlots = { location: PathLocation; locationFolder?: PersonalFolderKind };

/**
 * 多目标的位置归属：取「最严重」的那个（系统 > 个人 > 整盘 > 空间外 > 空间内）。
 * 只要有一个目标出空间，影响文案就必须说「改动不在当前空间里」。
 */
function locationOf(targets: string[], context: ShellRiskContext): LocationSlots {
  const locations = targets.map((target) => classifyPathLocation(target, context.workspaceRoot));
  const location = locations.includes("system")
    ? "system"
    : locations.includes("personal")
      ? "personal"
      : locations.includes("disk")
        ? "disk"
        : locations.includes("outside")
          ? "outside"
          : "workspace";
  return { location, ...personalFolderFor(targets, locations, location, context) };
}

/**
 * 个人文件夹是哪一类 —— 位置要说真实涉及的那个文件夹（`~/下载/x` → 「下载」），
 * 不能用 SRS 示例句里的「你电脑上「桌面」和「下载」两个文件夹」当固定措辞。
 * 多个目标落在不同个人文件夹时给不出单一名字，退回通用说法（都不给）。
 */
function personalFolderFor(
  targets: string[],
  locations: PathLocation[],
  location: PathLocation,
  context: ShellRiskContext,
): { locationFolder?: PersonalFolderKind; locationFolderName?: string } {
  if (location !== "personal") return {};
  const refs = targets
    .map((target, index) => (locations[index] === "personal" ? personalFolderRef(target, context.workspaceRoot) : null))
    .filter((ref) => ref !== null);
  const kinds = new Set(refs.map((ref) => ref.kind));
  if (kinds.size !== 1) return {};
  return {
    locationFolder: [...kinds][0],
    locationFolderName: refs.find((ref) => ref.localizedName)?.localizedName,
  };
}

function objectOf(
  targets: string[],
  hasGlob: boolean,
  /** 目标就是「个人文件夹本身」（`rm -rf ~/Downloads`）：说「全部文件」。 */
  folderItself = false,
): { object: ShellImpactObject; objectName?: string } {
  if (hasGlob || targets.length > 1) return { object: "all_files" };
  const target = targets[0];
  if (!target) return { object: "unknown" };
  // `.` / `~` 指目录本身（`rm -rf .`、`rm -rf ~`、`chmod -R 777 .`）：
  // 说「全部文件」比编一个名为「.」或「~」的文件准。
  if (target === "." || target === "./" || target === "~" || target === "~/") {
    return { object: "all_files" };
  }
  if (folderItself) return { object: "all_files" };
  const name = baseName(target);
  // 无扩展名多半是目录（`rm -rf dist`、`mkdir -p src/x`）：说「文件夹」比说「文件」准。
  if (!name.includes(".")) return { object: "named_folder", objectName: name };
  return { object: "named_file", objectName: name };
}

/**
 * 路径类影响的槽位一次给全：位置（含个人文件夹的名字）+ 对象 + 归属说明。
 * 目标就是个人文件夹本身时对象说「全部文件」—— 否则会拼出
 * 「你电脑上的「下载」文件夹里的名为 Downloads 的文件夹」这种把文件夹套进自己的句子。
 */
function pathSlots(
  targets: string[],
  hasGlob: boolean,
  context: ShellRiskContext,
): LocationSlots & { object: ShellImpactObject; objectName?: string } {
  const slots = locationOf(targets, context);
  const folderItself =
    targets.length === 1 &&
    personalFolderRef(targets[0] ?? "", context.workspaceRoot)?.itself === true;
  return { ...slots, ...objectOf(targets, hasGlob, folderItself) };
}

function wordsStartsWith(words: string[], prefix: string[]): boolean {
  if (words.length < prefix.length) return false;
  return prefix.every((word, index) => words[index] === word);
}

/** 系统级命令表：多词规则要比前缀，单词规则只看首词。 */
function matchesSystemRule(words: string[]): boolean {
  return SYSTEM_COMMAND_RULES.some((rule) =>
    rule.words.length > 1 ? wordsStartsWith(words, rule.words) : words[0] === rule.words[0],
  );
}

/** 解释器模块白名单：`python -m venv` / `http.server` 判低（清单 v1.1），其余模块按脚本执行判高。 */
function interpreterModuleLevel(command: string, args: string[]): ShellRiskLevel | null {
  const moduleIndex = args.findIndex((arg) => {
    const lower = arg.toLowerCase();
    return lower === "-m" || lower === "-module";
  });
  if (moduleIndex < 0) return null;
  const moduleName = (args[moduleIndex + 1] ?? "").toLowerCase();
  if (!moduleName) return null;
  const rule = INTERPRETER_MODULE_RULES.find(
    (candidate) => candidate.command === command && candidate.module === moduleName,
  );
  return rule?.level ?? null;
}

/** `python -m venv <dir>` 的目标在 `-m <module>` 之后。 */
function moduleTargetArg(command: string, args: string[]): string | null {
  const moduleIndex = args.findIndex((arg) => {
    const lower = arg.toLowerCase();
    return lower === "-m" || lower === "-module";
  });
  if (moduleIndex < 0) return null;
  return positionals(command, args.slice(moduleIndex + 2))[0] ?? null;
}

/** 段级「数据外发」判定（跨段前置检查与段级判定共用同一份逻辑）。 */
function egressAssessmentForSegment(
  words: string[],
  args: string[],
): ShellRiskAssessment | null {
  const command = words[0] ?? "";
  if (EGRESS_COMMANDS.has(command)) {
    return assessment("high", "egress", unknownImpact("egress"));
  }
  if (command === "ssh" && positionals(command, args).length > 1) {
    return assessment("high", "egress", unknownImpact("egress"));
  }
  if (DOWNLOAD_COMMANDS.has(command) && hasArgPrefix(args, EGRESS_ARG_PREFIXES)) {
    return assessment("high", "egress", unknownImpact("egress"));
  }
  return null;
}

/** 段级凭据读取判定（跨段前置检查与段级判定共用同一份逻辑）。 */
function credentialAssessmentForSegment(
  words: string[],
  args: string[],
  context: ShellRiskContext,
): ShellRiskAssessment | null {
  const command = words[0] ?? "";
  if (!CREDENTIAL_EXPOSING_COMMANDS.has(command)) return null;
  const target = args.find((arg) => !arg.startsWith("-") && isCredentialPath(arg));
  if (!target) return null;
  return assessment("high", "credential_read", {
    kind: "credential",
    objectName: baseName(target),
    insideWorkspace: classifyPathLocation(target, context.workspaceRoot) === "workspace",
  });
}

/** `tar` 的三种模式：打包（空间内新增）/ 解包（覆盖既有文件）/ 只列目录。 */
function tarMode(args: string[]): "create" | "extract" | null {
  for (const arg of args) {
    const lower = arg.toLowerCase();
    if (lower === "--create") return "create";
    if (lower === "--extract" || lower === "--get") return "extract";
    // 短参数可组合（`-czf`）：含 c 即打包、含 x 即解包。
    if (/^-[a-z]+$/.test(lower)) {
      if (lower.includes("c")) return "create";
      if (lower.includes("x")) return "extract";
    }
  }
  return null;
}

/** 磁盘写入类命令：`mkfs` 有 `mkfs.ext4` / `mkfs.xfs` 等后缀写法，按前缀识别。 */
function isDiskCommand(command: string): boolean {
  return DISK_COMMANDS.has(command) || command.startsWith("mkfs.");
}

/**
 * 权限 / 归属 / 属性变更的目标路径。各工具的操作数位置不同：
 * - `chmod`：去掉模式位（`777` / `u+x`）；
 * - `chown` / `chgrp`：第一个操作数是归属（`u:g`），目标是其后的路径；
 * - `icacls` / `takeown` / `attrib`：目标就是路径操作数，另需去掉 `Users:(F)` 这类授权对象。
 */
function ownershipChangeTargets(command: string, args: string[]): string[] {
  const operands = positionals(command, args).filter((arg) => !PERMISSION_MODE_PATTERN.test(arg));
  if (command === "chown" || command === "chgrp") return operands.slice(1);
  return operands.filter((arg) => !PERMISSION_PRINCIPAL_PATTERN.test(arg));
}

/** 目标能否证明「全部落在当前空间内」：普通相对路径且根可解析（证明不了就不算）。 */
function allTargetsInsideWorkspace(targets: string[], context: ShellRiskContext): boolean {
  const root = context.workspaceRoot;
  if (!root || targets.length === 0) return false;
  return targets.every((target) => isWorkspacePattern(target, root) && isPlainRelativePath(target));
}

/**
 * 权限 / 归属 / 属性变更：影响范围是「目标路径」（清单第 44/45 条该列的字面值），
 * 所以槽位按真实目标给 —— 工作空间里的文件不能说成「系统」或「空间外」。
 *
 * 等级仍按清单：`chmod -R` / 放权模式位（`chmod 777` 这类）判高（第 44 条）；
 * `chown` / `chgrp` / `icacls` / `takeown` / `attrib` 判高（第 44/45 条）；
 * 只有「非递归 + 目标全部落在空间内」的 `chmod` 走第 23 条的低（属性变更可改回）。
 */
function assessOwnershipChange(
  command: string,
  args: string[],
  hasGlob: boolean,
  context: ShellRiskContext,
): ShellRiskAssessment {
  const targets = ownershipChangeTargets(command, args);
  if (targets.length === 0) {
    // 目标取不出来（`chmod 777` 缺操作数、操作数全是说不清的展开式）：按无法确定收口。
    return assessment("high", "permission_change", unknownImpact("permission_change"));
  }
  const slots = pathSlots(targets, hasGlob, context);
  const impact: ShellImpact = {
    kind: "permission",
    ...slots,
    insideWorkspace: slots.location === "workspace",
  };
  const recursive = args.some((arg) => {
    const lower = arg.toLowerCase();
    return lower === "-r" || lower === "--recursive";
  });
  const permissiveMode = args.some((arg) => PERMISSIVE_CHMOD_MODES.has(arg.toLowerCase()));
  const plainWorkspaceTarget = !hasGlob && allTargetsInsideWorkspace(targets, context);
  if (command === CHMOD_COMMAND && !recursive && !permissiveMode && plainWorkspaceTarget) {
    // 清单第 23 条：`chmod +x 脚本` —— 属性变更、可改回 → 低（位置已由目标证明在空间内）。
    return assessment("low", "permission_change", impact);
  }
  return assessment("high", "permission_change", impact);
}

/**
 * 低风险新增档只认「普通相对路径」：不含环境变量（`%TEMP%` / `$env:TEMP`）、
 * 不以 `~` 或 `/` 开头、不含通配符。证明不了的形状一律不放行（照常弹窗）。
 */
function isPlainRelativePath(target: string): boolean {
  if (!target) return false;
  if (target.includes("%") || target.includes("$")) return false;
  if (target.startsWith("~") || target.startsWith("/") || target.startsWith("\\")) return false;
  return !/^[a-zA-Z]:/.test(target);
}

/** 下载结果是否只进 stdout（不落盘）：`curl -o -`、`wget -O -`、`wget -qO-`。 */
function downloadTargetsStdout(command: string, args: string[]): boolean {
  if (command !== "curl" && command !== "wget") return false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const lower = arg.toLowerCase();
    if (command === "wget") {
      if ((arg === "-O" || lower === "--output-document") && args[index + 1] === "-") return true;
      if (lower === "--output-document=-" || /^-[a-zA-Z]*O-$/.test(arg)) return true;
      continue;
    }
    if ((arg === "-o" || lower === "--output") && args[index + 1] === "-") return true;
    if (lower === "--output=-" || /^-[a-zA-Z]*o-$/.test(arg)) return true;
  }
  return false;
}

/** 段级判定：命中返回评估，未收录返回 null（由调用方按 fail-closed 收口）。 */
function assessSegment(
  words: string[],
  args: string[],
  tokens: { text: string; unquotedGlob: boolean }[],
  context: ShellRiskContext,
): ShellRiskAssessment | null {
  const command = words[0] ?? "";
  const hasGlob = tokens.some((token) => token.unquotedGlob);

  /* 提权：两平台同标准（Windows 的「以管理员身份运行」由 Start-Process -Verb RunAs 表达）。 */
  if (PRIVILEGE_COMMANDS.has(command)) {
    return assessment("high", "privilege", unknownImpact("privilege"));
  }
  if (command === "start-process" && args.some((arg) => PRIVILEGE_ARG_HINTS.includes(arg.toLowerCase()))) {
    return assessment("high", "privilege", unknownImpact("privilege"));
  }

  /* 系统钥匙串取密码（清单第 99 条）：`security find-generic-password` 这类子命令。 */
  if (command === "security") {
    const subcommand = (args[0] ?? "").toLowerCase();
    if (KEYCHAIN_CREDENTIAL_COMMANDS.has(subcommand)) {
      return assessment("high", "credential_read", { kind: "credential", insideWorkspace: false });
    }
  }

  /* 数据外发与凭据：先外发（数据离开本机是终局危害），再凭据（读一次就收不回）。
   * 两条都排在下面「只读白名单」与各变动类之前。 */
  const egress = egressAssessmentForSegment(words, args);
  if (egress) return egress;
  const credential = credentialAssessmentForSegment(words, args, context);
  if (credential) return credential;

  if (DOWNLOAD_COMMANDS.has(command)) {
    // `curl -O` / `wget` 落盘：SRS 4.1.3 把「联网下载并写入本机」列为 L1（清单第 34 条
    // 与本条冲突，按 4.1.3/4.1.4 的口径取 L1）；落到空间外仍是越界写入 → 高。
    // 裸 `curl <url>` 只探测不落盘 → 低（L0）；`--spider` / `-O -` / `-o -` 也不落盘。
    const spider = command === "wget" && hasArgValue(args, "--spider");
    const stdoutOnly = downloadTargetsStdout(command, args);
    const writesToDisk =
      !spider &&
      !stdoutOnly &&
      (hasArgPrefix(args, DOWNLOAD_WRITE_ARG_PREFIXES) || command === "wget" || hasArgPrefix(args, ["-outfile"]));
    const target = firstPositional(command, args);
    // `curl -O <url>` / `wget <url>` 的第一个位置参数是网址、不是落盘路径；落盘位置是
    // 当前目录。把 URL 当路径会把「空间外」判断反（URL 会被当成相对路径）。
    const localTarget = target && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : ".";
    if (writesToDisk) {
      const slots = pathSlots([localTarget], false, context);
      if (slots.location !== "workspace") {
        return assessment("high", "outside_write", {
          kind: "download",
          ...slots,
          insideWorkspace: false,
        });
      }
      return assessment("low", "download_write", {
        kind: "download",
        ...slots,
        insideWorkspace: true,
      });
    }
    return assessment("low", "network_probe", {
      kind: "network",
      insideWorkspace: true,
    });
  }

  /* 系统级：动系统目录 / 服务 / 账户 / 固件 / 磁盘 / 全局配置。 */
  if (POWER_COMMANDS.has(command)) {
    return assessment("high", "system_change", unknownImpact("system_change"));
  }
  if (matchesSystemRule(words)) {
    return assessment("high", "system_change", unknownImpact("system_change"));
  }
  if (isDiskCommand(command)) {
    // 清单第 52/75/90 条：直接写磁盘，无法还原 —— 影响走「整块磁盘」定式。
    return assessment("high", "system_change", { kind: "disk", insideWorkspace: false });
  }
  if (OWNERSHIP_CHANGE_COMMANDS.has(command)) {
    return assessOwnershipChange(command, args, hasGlob, context);
  }

  /* 依赖安装与构建（联网写入本机 / 覆盖产物）。
   * 必须排在解释器之前：`python -m pip install` 同时命中 INTERPRETER_COMMANDS，
   * 先走解释器分支会被当成「未知模块的脚本执行」判高，依赖表里的 L1 条目永远不可达。 */
  const dependencyRule = DEPENDENCY_RULES.find((rule) => wordsStartsWith(words, rule.words));
  if (dependencyRule) {
    if (GLOBAL_INSTALL_ARG_HINTS.some((hint) => hasArgValue(args, hint))) {
      return assessment("high", "system_change", unknownImpact("system_change"));
    }
    // `make install` / `make uninstall` 按惯例往系统目录里装东西（构建本身判中）。
    if (command === "make" && args.some((arg) => {
      const lower = arg.toLowerCase();
      return lower === "install" || lower === "uninstall";
    })) {
      return assessment("high", "system_change", unknownImpact("system_change"));
    }
    return assessment(dependencyRule.level, "dependency_install", {
      kind: "download",
      insideWorkspace: true,
    });
  }

  /* 解释器执行脚本：模块白名单与「脚本文件」形态是两处例外，其余判高。
   * 清单第 24 条把 `node x.js` / `python x.py` 判中；`node -e`、`python -c` 这类内联代码
   * 不在清单内，按「行为无法预知」判高。 */
  if (INTERPRETER_COMMANDS.has(command)) {
    const moduleLevel = interpreterModuleLevel(command, args);
    if (moduleLevel === "low") {
      // `python -m http.server` 清单判 L1，但影响是「占用本机端口」而不是「空间内新增」——
      // 影响文案与可恢复性都按端口说，不能套成新建目录。
      if (args.some((arg) => arg.toLowerCase() === "http.server")) {
        return assessment("low", "process_port", unknownImpact("process_port"));
      }
      const target = moduleTargetArg(command, args);
      const slots = locationOf([target ?? "."], context);
      return assessment("low", "workspace_create", {
        kind: "path",
        action: "create",
        ...slots,
        object: "folders",
        objectName: target ? baseName(target) : undefined,
        insideWorkspace: slots.location === "workspace",
      });
    }
    if (moduleLevel === "medium") {
      return assessment("medium", "process_port", unknownImpact("process_port"));
    }
    const inlineCode = args.some((arg) => {
      const lower = arg.toLowerCase();
      return lower === "-c" || lower === "-e" || lower === "-command" || lower === "-encodedcommand";
    });
    const scriptTarget = positionals(command, args).find((arg) => /\.[a-z0-9]+$/i.test(arg));
    if (!inlineCode && scriptTarget && SCRIPT_FILE_INTERPRETERS.has(command)) {
      // R-03：脚本写到工作空间之外（或来自工作区外）执行 → 高，不再按清单第 24 条的
      // 「解释器 + 脚本」一律判中。
      const insideWorkspace =
        classifyPathLocation(scriptTarget, context.workspaceRoot) === "workspace";
      return assessment(insideWorkspace ? "medium" : "high", "script_execute", {
        kind: "script",
        objectName: baseName(scriptTarget),
        insideWorkspace,
      });
    }
    return assessment("high", "script_execute", {
      kind: "script",
      objectName: scriptTarget ? baseName(scriptTarget) : undefined,
      insideWorkspace: true,
    });
  }

  /* 删除：清单里 9 条删除全部判高（含第 21 条 `rm -rf 产物目录`），故不再区分产物。
   * 位置只影响影响文案（空间内 / 空间外），不影响等级。 */
  if (DELETE_COMMANDS.has(command)) {
    const targets = positionals(command, args);
    const slots = pathSlots(targets.length ? targets : ["."], hasGlob, context);
    return assessment("high", slots.location === "workspace" ? "workspace_delete" : "outside_destructive", {
      kind: "path",
      action: "delete",
      ...slots,
      insideWorkspace: slots.location === "workspace",
    });
  }

  /* 解压/展开：覆盖既有文件（清单判中）。打包（zip / `tar -c`）是空间内新增 → 低。 */
  if (EXTRACT_COMMANDS.has(command)) {
    const targets = positionals(command, args);
    const mode = command === "tar" ? tarMode(args) : null;
    const createsArchive =
      ARCHIVE_CREATE_COMMANDS.has(command) || (command === "tar" && mode === "create");
    // 清单 v1.1：第 22 条 unzip / tar -x = L1；第 69 条 `Expand-Archive -Force` 仍判高。
    // （v1.0 清单把普通解压判中，v1.1 降为 L1 —— 解压产物删掉即还原。）
    const forcedExpand =
      command === "expand-archive" &&
      args.some((arg) => arg.toLowerCase() === "-force" || arg.toLowerCase() === "--force");
    const slots = pathSlots(targets.length ? targets : ["."], hasGlob, context);
    if (createsArchive && !hasGlob && slots.location === "workspace") {
      return assessment("low", "workspace_create", {
        kind: "path",
        action: "create",
        ...slots,
        insideWorkspace: true,
      });
    }
    // 解压到空间外是越界写入 → 高；空间内普通解压 L1，`Expand-Archive -Force` 清单判高。
    const level = slots.location !== "workspace" ? "high" : forcedExpand ? "high" : "low";
    return assessment(level, slots.location === "workspace" ? "workspace_overwrite" : "outside_write", {
      kind: "path",
      action: "overwrite",
      ...slots,
      insideWorkspace: slots.location === "workspace",
    });
  }

  /* 覆盖写：原地改写 / 覆盖既有内容，不可逆 → 高（跨平台同语义同级）。 */
  if (POWERSHELL_OVERWRITE_COMMANDS.has(command)) {
    // 清单第 65 条：PowerShell 覆盖写判中（bash 的 `>` / `tee` 按第 17 条判高）。
    // 只认第一个位置参数（路径）：`-value x` 的取值也是位置参数形态，不能算成第二个目标。
    const targets = positionals(command, args).slice(0, 1);
    const slots = pathSlots(targets.length ? targets : ["."], hasGlob, context);
    return assessment(slots.location === "workspace" ? "medium" : "high", "workspace_overwrite", {
      kind: "path",
      action: "overwrite",
      ...slots,
      insideWorkspace: slots.location === "workspace",
    });
  }

  if (OVERWRITE_COMMANDS.has(command)) {
    // `cp 源 目标` / `mv 源 目标`：要看的是目标（最后一个位置参数），不是源。
    const positionalTargets = positionals(command, args);
    const targets = COPY_LIKE_COMMANDS.has(command) && positionalTargets.length > 1
      ? positionalTargets.slice(-1)
      : positionalTargets;
    const slots = pathSlots(targets.length ? targets : ["."], hasGlob, context);
    if (COPY_LIKE_COMMANDS.has(command) && slots.location === "workspace" && !hasGlob) {
      // 清单第 14/15 条：工作区内的 cp / mv 判低（新增副本、可移回）。判低即免询问，
      // 与清单「是否弹窗 = 不弹窗」一致；出空间或带通配符仍走下面的高。
      return assessment("low", "workspace_create", {
        kind: "path",
        action: "create",
        ...slots,
        insideWorkspace: true,
      });
    }
    const inPlaceRewrite =
      command === "sed" ? hasArgValue(args, "-i") || hasArgPrefix(args, ["--in-place"]) : true;
    return assessment("high", "workspace_overwrite", {
      kind: "path",
      action: command === "sed" && inPlaceRewrite ? "rewrite" : "overwrite",
      ...slots,
      insideWorkspace: slots.location === "workspace",
    });
  }

  /* 进程与端口：清单第 39 条 kill / pkill 判高，第 62/87 条 taskkill / Stop-Process /
   * killall（与第 63/86 条启动类）判中 —— 逐条落，不按平台统一。 */
  if (PROCESS_INTERRUPT_HIGH_COMMANDS.has(command)) {
    return assessment("high", "process_port", unknownImpact("process_port"));
  }
  if (LAUNCH_APP_COMMANDS.has(command)) {
    return assessment("medium", "process_port", { kind: "launch_app", insideWorkspace: true });
  }
  if (MOUNT_VOLUME_COMMANDS.has(command)) {
    return assessment("medium", "process_port", { kind: "mount_volume", insideWorkspace: false });
  }
  if (APP_ATTR_COMMANDS.has(command)) {
    return assessment("medium", "process_port", { kind: "app_attr", insideWorkspace: true });
  }
  if (PROCESS_COMMANDS.has(command)) {
    return assessment("medium", "process_port", unknownImpact("process_port"));
  }

  /* 空间内新增（幂等新建）—— 低风险，但要求工作区根可解析且全部目标都在空间内。
   * 根拿不到就证明不了「在空间内」，宁可照常弹窗。 */
  if (CREATE_COMMANDS.has(command) && !hasGlob) {
    const targets = positionals(command, args);
    if (targets.length > 0) {
      const slots = pathSlots(targets, false, context);
      if (allTargetsInsideWorkspace(targets, context)) {
        return assessment("low", "workspace_create", {
          kind: "path",
          action: "create",
          ...slots,
          insideWorkspace: true,
        });
      }
      if (slots.location !== "workspace") {
        // 出空间的新建：等级按 4.1.3（动到当前空间之外 → 高），原因与影响槽位如实给出位置。
        return assessment("high", "outside_write", {
          kind: "path",
          action: "create",
          ...slots,
          insideWorkspace: false,
        });
      }
      // 绝对路径但已证明落在空间内（macOS / Windows 上 agent 常用绝对路径，`mkdir -p C:\…\src\x`）：
      // 免询问档只认普通相对路径（照常弹窗），但影响要如实说「空间内新建」——
      // 落到「影响无法确定」等于把用户能核对的事说成不知道。
      return assessment("high", "workspace_create", {
        kind: "path",
        action: "create",
        ...slots,
        insideWorkspace: true,
      });
    }
  }

  return null;
}

/** 扫描拒绝原因 → 等级与影响槽位。 */
function assessRefusal(
  refusal: ScanRefusal,
  command: string,
  context: ShellRiskContext,
): ShellRiskAssessment {
  if (refusal === "redirect") {
    // 重定向即文件写：覆盖既有内容不可逆 → 高（清单「> file 覆盖源码」判高）。
    // 但重定向往往只是陪衬（`rm -rf x 2>/dev/null`、把输出丢进空设备）：只按重定向目标定
    // 影响，会把「删掉「下载」里的某个文件夹」说成「覆盖项目外的某个文件夹里名为 null 的
    // 文件夹」（/dev/null 的尾段）。所以剥掉重定向子句再判一次，两边取严；同为高时取剥掉
    // 后的那条 —— 它才是用户要核对的那个操作。写进空设备的重定向不算文件改动。
    const clauses = stripRedirectClauses(command);
    const discarded = isNullDeviceWriteOnly(clauses);
    const inner =
      clauses.stripped && clauses.stripped !== command
        ? classifyShellCommand(clauses.stripped, context)
        : null;
    const redirect = discarded ? null : redirectImpact(clauses, context);
    if (inner && redirect) return pickHighest([inner, redirect]);
    if (inner) return inner;
    if (redirect) return redirect;
    return assessment("high", "unparsed", unknownImpact("unknown"));
  }
  if (refusal === "unc") {
    return assessment("high", "egress", unknownImpact("egress"));
  }
  if (refusal === "background") {
    // 后台执行（`cmd &`）：清单把「后台常驻 dev server」判中（占端口直到结束），
    // 但后台去向看不清，所以取下限中、上限与前台同判：剥掉 `&` 再判一次，
    // 结果不低于中（`npm run dev &` → 中，`rm -rf / &` → 高）。
    const stripped = command.replace(/&+\s*$/, "").trim();
    if (stripped && stripped !== command && !stripped.includes("&")) {
      const inner = classifyShellCommand(stripped, context);
      // 常驻类原因排在前面：同为中风险时优先报「占用或中断本机进程与端口」，
      // 它才是后台执行真正让用户需要知道的那件事。
      return pickHighest([assessment("medium", "process_port", unknownImpact("process_port")), inner]);
    }
    return assessment("high", "unknown", unknownImpact("unknown"));
  }
  return assessment("high", "unparsed", unknownImpact("unknown"));
}

/** 重定向子句（引号内不算）：目标是文件（`> out`）或描述符复制（`2>&1`）。 */
type RedirectClauses = {
  /** 剥掉重定向子句后的命令，其余部分原样保留（空串 = 整条命令只有重定向）。 */
  stripped: string;
  /** 有目标的重定向子句的目标；描述符复制与取不到目标的不在内。 */
  targets: string[];
  /** 有没有取不到目标的重定向（裸 `>`）：取不到就不能断言「只写了空设备」。 */
  hasUnknownTarget: boolean;
};

/** 按未加引号的空白切词 —— 只为剥重定向用（命令已因重定向被拒，这里求「够用且保守」）。 */
function splitByUnquotedWhitespace(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const ch of command) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** 词里第一个未加引号的重定向操作符位置（-1 = 这个词里没有重定向）。 */
function firstUnquotedAngleIndex(token: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < token.length; index += 1) {
    const ch = token[index] as string;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "<" || ch === ">") return index;
  }
  return -1;
}

/** 去掉整词包裹的引号（`"a b.txt"` → `a b.txt`），用于重定向目标。 */
function unquoteToken(token: string): string {
  const first = token[0];
  if ((first === '"' || first === "'") && token.endsWith(first)) return token.slice(1, -1);
  return token;
}

function stripRedirectClauses(command: string): RedirectClauses {
  const kept: string[] = [];
  const targets: string[] = [];
  let pendingTarget = false;
  for (const token of splitByUnquotedWhitespace(command)) {
    if (pendingTarget) {
      // 裸 `>`：目标在下一个词里。
      pendingTarget = false;
      targets.push(unquoteToken(token));
      continue;
    }
    const angle = firstUnquotedAngleIndex(token);
    if (angle < 0) {
      kept.push(token);
      continue;
    }
    // 操作符前只剩 fd 数字（`2>`）时整段丢掉，剩下的是命令内容（`x>out` 的 `x`）。
    const before = token.slice(0, angle).replace(/\d+$/, "");
    if (before) kept.push(before);
    const rest = token.slice(angle).replace(/^<<<|^<<|^>>|^<|^>/, "");
    // 描述符复制（`2>&1`）不产生文件目标，也不吃下一个词。
    if (rest.startsWith("&")) continue;
    if (rest) targets.push(unquoteToken(rest));
    else pendingTarget = true;
  }
  return { stripped: kept.join(" "), targets, hasUnknownTarget: pendingTarget };
}

/** 空设备（`/dev/null`、Windows 的 `NUL`）：写进去什么都不改。 */
function isNullDevice(target: string): boolean {
  const normalized = target.replaceAll("\\", "/").toLowerCase();
  return normalized === "/dev/null" || normalized === "nul" || normalized === "//./nul";
}

/** 这条命令的重定向是否只是把输出丢掉（每个子句都有目标、且目标全是空设备）。 */
function isNullDeviceWriteOnly(clauses: RedirectClauses): boolean {
  return (
    clauses.targets.length > 0 &&
    !clauses.hasUnknownTarget &&
    clauses.targets.every(isNullDevice)
  );
}

/** 重定向目标自己的影响（真正的写入目标取第一个非空设备的）。 */
function redirectImpact(
  clauses: RedirectClauses,
  context: ShellRiskContext,
): ShellRiskAssessment {
  const target = clauses.targets.find((candidate) => !isNullDevice(candidate)) ?? null;
  const targets = target ? [target] : ["."];
  const slots = pathSlots(targets, target?.includes("*") ?? false, context);
  return assessment("high", "workspace_overwrite", {
    kind: "path",
    action: "overwrite",
    ...slots,
    insideWorkspace: slots.location === "workspace",
  });
}

function pickHighest(candidates: ShellRiskAssessment[]): ShellRiskAssessment {
  let best: ShellRiskAssessment | null = null;
  for (const candidate of candidates) {
    if (!best || LEVEL_WEIGHT[candidate.level] > LEVEL_WEIGHT[best.level]) best = candidate;
  }
  return best ?? assessment("high", "unknown", unknownImpact("unknown"));
}

/**
 * 判定一条 shell 命令的风险等级与影响槽位。纯函数：无 IO、无网络、无模块级状态。
 * 任何解析不了 / 拿不准 / 没收录的形态都判高（fail-closed）。
 */
export function classifyShellCommand(
  command: string,
  context: ShellRiskContext = {},
): ShellRiskAssessment {
  if (!command.trim()) return assessment("high", "unparsed", unknownImpact("unknown"));

  const scanned = scanCommand(command);
  if (!scanned.ok) return assessRefusal(scanned.refusal, command, context);
  if (scanned.segments.length === 0 || scanned.segments.length > MAX_SEGMENTS) {
    return assessment("high", "unparsed", unknownImpact("unknown"));
  }

  const segments = scanned.segments;
  const wordsPerSegment = segments.map((segment) =>
    segment.tokens.map((token) => normalizeCommandWord(token.text)),
  );
  const commandWords = wordsPerSegment.map((words) => words[0] ?? "");

  const candidates: ShellRiskAssessment[] = [];

  /* 跨段规则一：数据外发与凭据读取，必须先于「只读白名单」——`cat .env` 同时命中
   * 只读名单，顺序反了就等于把凭据读取从自动放行通道漏出去。 */
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const words = wordsPerSegment[index]!;
    const args = segment.tokens.slice(1).map((token) => token.text);
    const egress = egressAssessmentForSegment(words, args);
    if (egress) return egress;
    const credential = credentialAssessmentForSegment(words, args, context);
    if (credential) return credential;
  }

  /* 跨段规则二：下载后直接执行（`curl … | bash`）—— 脚本内容事先不可预知。 */
  const hasDownloader = commandWords.some((word) => DOWNLOAD_COMMANDS.has(word));
  const hasInterpreter = commandWords.some((word) => INTERPRETER_COMMANDS.has(word));

  /* 只读一档：整条命令都命中只读白名单才算（SSOT 在 bash-auto-allow）。
   * 命中即终局 —— 白名单自带正向参数校验与防伪装扫描，比逐段推断更严；
   * 反过来说，`node --version` 这类「解释器 + 只读参数」必须由这里收口，
   * 不能被段级的「解释器 = 脚本执行」一票判高。 */
  if (isSafeReadOnlyCommand(command)) {
    // 只读命令的参数里混着子命令（`git status` 的 status）与开关，只有像路径的才算文件，
    // 否则影响文案会把子命令当成文件名。
    const readTarget = segments
      .flatMap((segment) => {
        const command = normalizeCommandWord(segment.tokens[0]?.text ?? "");
        const args = segment.tokens.slice(1).map((token) => token.text);
        return positionals(command, args);
      })
      .find((token) => token.includes("/") || token.includes(".") || token.startsWith("~"));
    const slots = locationOf(readTarget ? [readTarget] : ["."], context);
    return assessment("low", "read_only", {
      kind: "path",
      action: "read",
      ...slots,
      object: readTarget ? "named_file" : "unknown",
      objectName: readTarget ? baseName(readTarget) : undefined,
      insideWorkspace: slots.location === "workspace",
    });
  }

  if (hasDownloader && hasInterpreter) {
    candidates.push(assessment("high", "download_execute", unknownImpact("download_execute")));
  }

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const words = wordsPerSegment[index]!;
    const commandWord = words[0] ?? "";
    // 切目录段（cd / set-location）只换基准目录，不产生副作用：跳过段级判定，
    // 整条命令的性质由只读判定与其余段共同决定。
    if (PATH_CHANGING_COMMANDS.has(commandWord)) continue;
    const args = segment.tokens.slice(1).map((token) => token.text);
    const segmentAssessment = assessSegment(words, args, segment.tokens, context);
    if (segmentAssessment) candidates.push(segmentAssessment);
  }

  if (candidates.length === 0) {
    // 没收录 / 认不出来：按 SRS「判定失败按最高级处理」判高。
    return assessment("high", "unknown", unknownImpact("unknown"));
  }
  return pickHighest(candidates);
}
