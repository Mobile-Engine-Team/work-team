/**
 * shell 风险分级 —— 数据层：命令词与路径类别 → 等级。
 *
 * 与语义层（`shell-risk`）的分工：**本文件只放「什么词/什么形态算哪一类」的表**，
 * 不放判定顺序、不放解析逻辑。这样做的两个理由：
 * 1. 需求依据 SRS v1.1 第 4.1.11 节 102 条命令清单（替代 v1.0 的 xlsx），逐条比对的可执行
 *    规格在 `shell-risk-list-conformance.test.ts`；本表只放命令词与类别的对应，改词不改逻辑；
 * 2. 语义规则（提权 / 重定向 / 凭据 / 外发 / fail-closed 顺序）留在代码里 ——
 *    如果判定顺序也能被数据替换，等于给「放行与否」留了一个注入面。
 *
 * 只读命令**不在本表**：那一档的唯一事实源是 `bash-auto-allow`（约 110 词目 +
 * 正向参数白名单 + 防伪装扫描）。本表只列只读以外的类别，避免两份名单漂移。
 *
 * 定级口径（与 SRS 4.1.3 的三维模型对齐，跨平台同语义同级）：
 * - 高：动到当前空间之外 / 需要管理员权限 / 结果不可逆 / 数据离开本机 / 行为不可预知；
 * - 中：空间内覆盖可再生产的产物、占用或中断本机进程与端口；
 * - 低：只读、空间内新增且删除即可还原（含联网下载落盘到空间内，见 shell-risk 的前置条件）。
 */

import type { ShellRiskLevel } from "./shell-risk";

/* ── 提权（两平台同标准） ── */

export const PRIVILEGE_COMMANDS = new Set(["sudo", "doas", "pkexec", "runas"]);

/** PowerShell 提权写法：`Start-Process … -Verb RunAs`。 */
export const PRIVILEGE_ARG_HINTS = ["-verb", "runas"];

/* ── 凭据读取（读一次就收不回） ── */
// 清单本身在 @openwork/types/permission-paths（read 权限的 ask 规则同源），
// 这里只转发，避免命令定级与会话规则集各存一份。
export {
  CREDENTIAL_PATH_EXTENSIONS,
  CREDENTIAL_PATH_PATTERNS,
  CREDENTIAL_PATH_SEGMENTS,
} from "@openwork/types/permission-paths";

/** 环境变量名里的敏感词（无参 printenv/env 之外，点名读这些变量也判高）。 */
export const SECRET_ENV_NAME_HINTS: string[] = [
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "apikey",
  "api_key",
  "private_key",
  "access_key",
];

/* ── 数据外发（发出去就收不回） ── */

export const EGRESS_COMMANDS = new Set(["scp", "rsync", "nc", "ncat", "netcat", "socat", "telnet"]);

/** 带请求体的 curl/wget 参数前缀（把本机数据送到远端）。 */
export const EGRESS_ARG_PREFIXES: string[] = [
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "-f",
  "--form",
  "-t",
  "--upload-file",
  "-u",
  "--user",
  "--post-data",
  "--post-file",
  "--body-data",
  "--body-file",
];

/* ── 下载与「下载后直接执行」 ── */

export const DOWNLOAD_COMMANDS = new Set(["curl", "wget", "invoke-webrequest", "iwr"]);

/** 会落盘的下载参数前缀（curl -O / -o / --remote-name / --output）。 */
export const DOWNLOAD_WRITE_ARG_PREFIXES: string[] = [
  "-o",
  "--output",
  "-O",
  "--remote-name",
  "--remote-name-all",
];

/**
 * 清单第 24 条判中：`node x.js` / `python x.py` 这种「解释器 + 脚本文件」形态。
 * 只收清单点名的三个命令；其余解释器（bash/sh/perl/ruby/php/osascript…）不在清单内，
 * 按 fail-closed 判高。
 */
export const SCRIPT_FILE_INTERPRETERS = new Set(["node", "python", "python3"]);

/** 解释器：把脚本内容喂给它们执行，行为无法从命令行本身判断。 */
export const INTERPRETER_COMMANDS = new Set([
  "node",
  "deno",
  "bun",
  "python",
  "python2",
  "python3",
  "py",
  "bash",
  "sh",
  "zsh",
  "ksh",
  "fish",
  "perl",
  "ruby",
  "php",
  "lua",
  "rscript",
  "osascript",
  "eval",
  "source",
  "cmd",
  "powershell",
  "pwsh",
  "invoke-expression",
  "iex",
  "start-job",
]);

/**
 * 解释器模块白名单：`解释器 + -m/-Module` 这种写法里，少数模块有明确且可控的语义，
 * 不跟着「脚本执行 = 高」一票定罪（清单 v1.1：`python -m venv` 与 `-m http.server` 都判低）。
 * 不在表内的模块一律按脚本执行判高。
 */
export type InterpreterModuleRule = {
  /** 归一后的命令词。 */
  command: string;
  /** 模块名（小写）。 */
  module: string;
  level: ShellRiskLevel;
};

export const INTERPRETER_MODULE_RULES: InterpreterModuleRule[] = [
  { command: "python", module: "venv", level: "low" },
  { command: "python3", module: "venv", level: "low" },
  { command: "python", module: "http.server", level: "low" },
  { command: "python3", module: "http.server", level: "low" },
];

/* ── 系统级（动到系统目录 / 服务 / 账户 / 固件 / 磁盘） ── */

export type CommandRule = {
  /** 命令词前缀（归一后逐词相等）。 */
  words: string[];
  level: ShellRiskLevel;
};

export const SYSTEM_COMMAND_RULES: CommandRule[] = [
  { words: ["apt"], level: "high" },
  { words: ["apt-get"], level: "high" },
  { words: ["yum"], level: "high" },
  { words: ["dnf"], level: "high" },
  { words: ["pacman"], level: "high" },
  { words: ["zypper"], level: "high" },
  { words: ["brew"], level: "high" },
  { words: ["port"], level: "high" },
  { words: ["systemctl"], level: "high" },
  { words: ["service"], level: "high" },
  { words: ["journalctl"], level: "high" },
  { words: ["reg"], level: "high" },
  { words: ["regedit"], level: "high" },
  { words: ["defaults"], level: "high" },
  { words: ["pmset"], level: "high" },
  { words: ["csrutil"], level: "high" },
  { words: ["spctl"], level: "high" },
  { words: ["launchctl"], level: "high" },
  { words: ["schtasks"], level: "high" },
  { words: ["set-executionpolicy"], level: "high" },
  { words: ["new-localuser"], level: "high" },
  { words: ["add-localgroupmember"], level: "high" },
  { words: ["net", "user"], level: "high" },
  { words: ["net", "localgroup"], level: "high" },
  { words: ["stop-service"], level: "high" },
  { words: ["sc"], level: "high" },
  { words: ["diskpart"], level: "high" },
  { words: ["format-volume"], level: "high" },
  { words: ["diskutil"], level: "high" },
  { words: ["mkfs"], level: "high" },
  { words: ["fdisk"], level: "high" },
  { words: ["parted"], level: "high" },
  { words: ["bcdedit"], level: "high" },
  { words: ["netsh"], level: "high" },
  { words: ["vssadmin"], level: "high" },
  { words: ["wbadmin"], level: "high" },
  { words: ["tmutil"], level: "high" },
  { words: ["nvram"], level: "high" },
  { words: ["scutil"], level: "high" },
  { words: ["installer"], level: "high" },
  { words: ["softwareupdate"], level: "high" },
  { words: ["new-service"], level: "high" },
  { words: ["set-service"], level: "high" },
  { words: ["set-itemproperty"], level: "high" },
  { words: ["new-itemproperty"], level: "high" },
  { words: ["mount"], level: "high" },
  { words: ["umount"], level: "high" },
  { words: ["hostnamectl"], level: "high" },
  { words: ["visudo"], level: "high" },
  { words: ["crontab"], level: "high" },
  { words: ["at"], level: "high" },
];

/**
 * 改权限 / 改归属 / 改属性：清单第 44/45 条的「系统级操作」，但**影响范围是「目标路径」**
 * （清单该列的字面值），不是「系统」。所以这一族单独成表：等级走清单（高），影响槽位给真实路径。
 *
 * `chmod` 同时是清单第 23 条的低风险那条（`chmod +x 脚本`：属性变更可改回），
 * 等级由 `shell-risk` 按「是否递归、是否放权模式位、目标能否证明在空间内」决定。
 */
export const OWNERSHIP_CHANGE_COMMANDS = new Set([
  "chmod",
  "chown",
  "chgrp",
  "icacls",
  "takeown",
  "attrib",
]);

/** 需要管理员权限或动整块磁盘的单命令（`dd` 会写设备文件，`kill` 会中断进程，语义不同，见各自表）。 */
export const DISK_COMMANDS = new Set(["dd", "mkfs", "fdisk", "parted", "diskpart", "diskutil"]);

/** 关机/重启整台机器（SRS：影响整台机器 → 高）。 */
export const POWER_COMMANDS = new Set(["shutdown", "reboot", "halt", "poweroff", "restart-computer"]);

/* ── 删除与覆盖（按目标归属与可再生性细分） ── */

/**
 * Windows 原生命令的 `/x` 参数是开关（`del /s`、`taskkill /PID`、`schtasks /query`），
 * 不是 POSIX 绝对路径。不做这一步会把开关当路径读，位置槽位直接说错。
 */
export const SLASH_FLAG_COMMANDS = new Set([
  "del",
  "erase",
  "rd",
  "rmdir",
  "taskkill",
  "tasklist",
  "schtasks",
  "netsh",
  "reg",
  "sc",
  "net",
  "icacls",
  "takeown",
  "xcopy",
  "robocopy",
  "attrib",
  "findstr",
  "format",
  "format-volume",
  "ipconfig",
  "where",
  "where.exe",
  "openfiles",
  "fsutil",
  "powercfg",
  "bcdedit",
  "diskpart",
  "vssadmin",
  "wbadmin",
  "certutil",
  "pnputil",
]);

export const DELETE_COMMANDS = new Set([
  "rm",
  "rmdir",
  "remove-item",
  "ri",
  "del",
  "erase",
  "rd",
  "unlink",
  "shred",
  "srm",
  "clean",
  "trash",
]);

/** 覆盖写命令（原地改写/覆盖既有文件）。 */
export const OVERWRITE_COMMANDS = new Set([
  "sed",
  "tee",
  "truncate",
  "cp",
  "copy",
  "copy-item",
  "mv",
  "move",
  "move-item",
  "robocopy",
  "install",
  "rsync",
]);

/**
 * 清单第 65 条：PowerShell 的覆盖写在清单里判中（与第 17 条 bash 的 `>` / `tee` 判高
 * 不同级）。按条目逐条落，空间内判中、出空间仍判高。
 */
export const POWERSHELL_OVERWRITE_COMMANDS = new Set([
  "set-content",
  "out-file",
  "add-content",
  "clear-content",
]);

/** 解压/展开：覆盖既有文件（清单 v1.1 第 22 条降到低；第 69 条 `Expand-Archive -Force` 仍判高）。 */
export const EXTRACT_COMMANDS = new Set([
  "unzip",
  "expand-archive",
  "tar",
  "zip",
  "7z",
  "7za",
  "gzip",
  "gunzip",
  "bunzip2",
  "xz",
  "unrar",
]);

/** 打包（空间内新增压缩包，删掉即还原 → 清单判低）。`tar -c` 见 shell-risk 的旗标判定。 */
export const ARCHIVE_CREATE_COMMANDS = new Set(["zip"]);

/* ── 依赖安装与构建（联网写入本机 / 覆盖产物） ── */

export type DependencyRule = {
  /** 命令词前缀（归一后逐词相等）。 */
  words: string[];
  level: ShellRiskLevel;
};

export const DEPENDENCY_RULES: DependencyRule[] = [
  { words: ["npm", "install"], level: "low" },
  { words: ["npm", "i"], level: "low" },
  { words: ["npm", "ci"], level: "low" },
  { words: ["npm", "update"], level: "medium" },
  { words: ["npm", "view"], level: "low" },
  { words: ["npm", "info"], level: "low" },
  { words: ["npm", "outdated"], level: "low" },
  { words: ["npm", "run"], level: "low" },
  { words: ["npm", "exec"], level: "low" },
  { words: ["npm", "link"], level: "low" },
  { words: ["npm", "publish"], level: "high" },
  { words: ["pnpm", "install"], level: "medium" },
  { words: ["pnpm", "i"], level: "medium" },
  { words: ["pnpm", "add"], level: "medium" },
  { words: ["pnpm", "update"], level: "medium" },
  { words: ["pnpm", "run"], level: "medium" },
  { words: ["yarn", "install"], level: "medium" },
  { words: ["yarn", "add"], level: "medium" },
  { words: ["yarn", "run"], level: "medium" },
  { words: ["npx"], level: "low" },
  { words: ["pnpx"], level: "low" },
  { words: ["pip", "install"], level: "low" },
  { words: ["pip", "download"], level: "low" },
  { words: ["pip3", "install"], level: "low" },
  { words: ["python", "-m", "pip"], level: "low" },
  { words: ["python3", "-m", "pip"], level: "low" },
  { words: ["poetry", "add"], level: "medium" },
  { words: ["uv", "pip"], level: "medium" },
  { words: ["uv", "add"], level: "medium" },
  { words: ["go", "get"], level: "medium" },
  { words: ["go", "install"], level: "medium" },
  { words: ["cargo", "install"], level: "medium" },
  { words: ["cargo", "build"], level: "medium" },
  { words: ["gem", "install"], level: "medium" },
  { words: ["bundle", "install"], level: "medium" },
  { words: ["tsc"], level: "low" },
  { words: ["vite"], level: "low" },
  { words: ["webpack"], level: "medium" },
  { words: ["esbuild"], level: "medium" },
  { words: ["rollup"], level: "medium" },
  { words: ["next"], level: "medium" },
  { words: ["nuxt"], level: "medium" },
  { words: ["ffmpeg"], level: "low" },
  { words: ["make"], level: "medium" },
  { words: ["cmake"], level: "medium" },
  { words: ["gcc"], level: "medium" },
  { words: ["g++"], level: "medium" },
  { words: ["clang"], level: "medium" },
  { words: ["cargo", "run"], level: "medium" },
  { words: ["go", "run"], level: "medium" },
  { words: ["dotnet", "build"], level: "medium" },
  { words: ["dotnet", "run"], level: "medium" },
  { words: ["mvn"], level: "medium" },
  { words: ["gradle"], level: "medium" },
];

/** 全局/系统级安装：命中这些参数即升为高（装到系统目录，影响所有项目）。 */
export const GLOBAL_INSTALL_ARG_HINTS: string[] = [
  "-g",
  "--global",
  "--location=global",
  "-user",
  "-scope",
];

/* ── 进程与端口 ── */

/**
 * 清单第 39 条把 `kill` / `pkill` 判高（同一条依据「会中断正在运行的进程」在
 * 第 62 条 `Stop-Process` / `taskkill`、第 87 条 `killall` 上都判中）。
 * 清单是本次的权威，按条目逐条落，不按平台统一 —— 见 PRD「清单一致性」。
 */
export const PROCESS_INTERRUPT_HIGH_COMMANDS = new Set(["kill", "pkill"]);

/** 清单第 62/87 条：中断本机进程 —— 文案「会中断或占用…」。 */
export const PROCESS_COMMANDS = new Set(["killall", "stop-process", "taskkill"]);

/** 清单第 63/86 条：启动本机程序。 */
export const LAUNCH_APP_COMMANDS = new Set(["open", "start-process", "xdg-open", "subl", "code"]);

/** 清单第 84 条：挂载磁盘卷。 */
export const MOUNT_VOLUME_COMMANDS = new Set(["hdiutil"]);

/** 清单第 85/88/89 条：改本机应用的签名/属性/安装记录。 */
export const APP_ATTR_COMMANDS = new Set(["xattr", "codesign", "pkgutil"]);

/** 清单第 99 条：系统钥匙串里的凭据（读一次就收不回）。 */
export const KEYCHAIN_CREDENTIAL_COMMANDS = new Set([
  "find-generic-password",
  "find-internet-password",
  "dump-keychain",
  "export",
]);

/* ── 空间内「新增且可还原」的低风险写入 ── */

/** 幂等新建：同名已存在也不破坏内容（mkdir -p / touch 只更新时间戳）。 */
export const CREATE_COMMANDS = new Set(["mkdir", "md", "touch", "new-item", "ni"]);

/** 只加执行位（`chmod +x`）：属性变更，可改回。 */
export const CHMOD_COMMAND = "chmod";
