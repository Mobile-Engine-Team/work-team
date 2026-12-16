/**
 * 让**预置 sidecar 组件**（python / node / uv / git …）稳定赢过用户系统上的同名组件。
 *
 * 背景：`runtime.mjs` 的 `enrichedPath` 已经把 sidecar 目录排在 PATH 最前，但这个顺序
 * 在 login shell 中会被推翻；OpenCode 的命令工具与会话 shell 使用不同的调用形状：
 *
 *   zsh  → ["-l","-c", `source ~/.zshenv; source "${ZDOTDIR:-$HOME}/.zshrc"; cd; eval <cmd>`, …]
 *   bash → 命令工具通过 spawn(command, { shell }) 跑 -c；会话 shell 另走 -l -c 并显式 source ~/.bashrc
 *   pwsh → ["-NoProfile","-Command", cmd]      ← 不加载 profile，本模块无需介入
 *   其它 → ["-c", cmd]                          ← 同上
 *
 * login shell 会重跑 `/etc/zprofile`（内含 `path_helper`，把 /usr/bin 等**重排到最前**）
 * 与用户 dotfiles（brew shellenv / nvm / pyenv 都是 prepend），我们排好的顺序整体失效。
 * 实测：同一条 PATH，加 `-l` 前 `python3` 命中 sidecar，加 `-l` 后命中 /usr/bin。
 *
 * 解法不是绕开 login shell（那会把用户的别名/代理/自定义变量一起丢掉），而是让我们的
 * prepend 成为 shell 初始化的**最后一句**：提供一套托管初始化文件，先 source 用户真实的
 * 同名文件，再把 sidecar 目录放回最前。
 *
 *   zsh  —— OpenCode 显式 source `${ZDOTDIR:-$HOME}/.zshrc`,且那是 cd+eval 前的最后一步,
 *           所以设 ZDOTDIR 指向托管目录即可,不需要 wrapper、不改 shell 配置。
 *   bash —— wrapper 在 -c 命令前加载托管 .bashrc；-l -c 仍临时改 HOME 重定向显式 source。
 *
 * 托管文件写在 userData 下、运行时生成,不进安装包 —— 与 Windows 那个必须随包发的编译
 * 产物(resources/shell-wrappers/win32/**)不同,这里都是纯脚本。
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** 托管目录名,挂在 userData 下,与 uv-cache / npm-cache / python-cache 同级。 */
export const SHELL_INIT_DIR_NAME = "shell-init";

/**
 * 子进程环境里承载 sidecar 目录列表的变量(平台分隔符连接)。托管脚本只读它,
 * 因此脚本内容是静态的 —— sidecar 路径变了不需要重新生成文件。
 */
export const SIDECAR_PATH_ENV = "MOBILEWORK_SIDECAR_PATH";
/** 用户**原本**的 ZDOTDIR(没设则为其 home)。托管 zsh 脚本据此 source 用户配置。 */
export const USER_ZDOTDIR_ENV = "MOBILEWORK_USER_ZDOTDIR";
/** 用户**真实**的 HOME。bash 分支会临时改写 HOME,托管脚本据此还原。 */
export const USER_HOME_ENV = "MOBILEWORK_USER_HOME";
/**
 * 托管 bash wrapper 的绝对路径。与 `MOBILEWORK_POWERSHELL_UTF8_WRAPPER` 同一套路:
 * 由子进程 env 承载,`prepareFallbackManagedOpencodeEnv` 据此 pin OpenCode 的 shell 配置。
 */
export const BASH_WRAPPER_ENV = "MOBILEWORK_BASH_WRAPPER";

/**
 * 该平台 / 该 shell 需要哪种介入。
 *
 * - `zdotdir`     设 ZDOTDIR 指向托管 zsh 目录（zsh，含 SHELL 未设时 OpenCode 回落的 /bin/zsh）
 * - `bash-wrapper` pin OpenCode 的 shell 配置到托管 bash wrapper
 * - `none`        无需介入：pwsh 走 -NoProfile，sh/dash/ksh 走 ["-c"]，都不加载 dotfile
 *
 * fish / nu 被 OpenCode 显式 deny 后回落 /bin/zsh，所以归入 `zdotdir`。
 *
 * @param {{ platform?: NodeJS.Platform, shellPath?: string }} [options]
 * @returns {"zdotdir" | "bash-wrapper" | "none"}
 */
export function resolveShellStrategy(options = {}) {
  const platform = options.platform ?? process.platform;
  // Windows 只会走 pwsh/powershell(-NoProfile)或 cmd(/c),两者都不读 profile。
  if (platform === "win32") return "none";

  const shellName = path.basename(String(options.shellPath ?? "").trim()).toLowerCase();
  // SHELL 未设 → OpenCode 的默认就是 /bin/zsh。
  if (!shellName) return "zdotdir";
  if (shellName === "zsh") return "zdotdir";
  if (shellName === "bash") return "bash-wrapper";
  // fish / nu 在 OpenCode 的表里是 deny,回落 /bin/zsh。
  if (shellName === "fish" || shellName === "nu") return "zdotdir";
  // sh / dash / ksh 及任何未知名字都走 ["-c", cmd],不加载 dotfile → 本就正确。
  return "none";
}

/**
 * 把预置目录放回 PATH 最前。先剔除 PATH 里已存在的同名条目再前置,这样即便本文件被
 * 重复 source(登录 shell + OpenCode 显式 source)也不会堆积。
 *
 * **zsh 与 bash 必须分开写**:zsh 默认不对未加引号的参数展开做分词(SH_WORD_SPLIT 关闭),
 * 同一段 POSIX `for ... in ${PATH}` 在 zsh 里只会迭代一次、去重整段失效(实测 PATH 里
 * 同一目录出现 3 次)。反正 .zshrc 只被 zsh 读、.bashrc 只被 bash 读,各用各的惯用法。
 */
const ZSH_PREPEND_SNIPPET = `
# MobileWork: 把预置组件目录放回最前(${'${A:|B}'} 是 zsh 的数组求差)。
if [[ -n "\${${SIDECAR_PATH_ENV}}" ]]; then
  typeset -a __mw_sidecars __mw_rest
  __mw_sidecars=("\${(@s.:.)${SIDECAR_PATH_ENV}}")
  __mw_rest=("\${(@s.:.)PATH}")
  __mw_rest=("\${(@)__mw_rest:|__mw_sidecars}")
  export PATH="\${(j.:.)__mw_sidecars}\${__mw_rest:+:}\${(j.:.)__mw_rest}"
  unset __mw_sidecars __mw_rest
fi
`;

const BASH_PREPEND_SNIPPET = `
# MobileWork: 把预置组件目录放回最前。bash 会对未加引号的展开分词,这里用 IFS=: 拆 PATH。
if [ -n "\${${SIDECAR_PATH_ENV}}" ]; then
  __mw_result=""
  __mw_ifs="\${IFS}"
  IFS=:
  for __mw_entry in \${PATH}; do
    case ":\${${SIDECAR_PATH_ENV}}:" in
      *":\${__mw_entry}:"*) ;;
      *) __mw_result="\${__mw_result}\${__mw_result:+:}\${__mw_entry}" ;;
    esac
  done
  IFS="\${__mw_ifs}"
  PATH="\${${SIDECAR_PATH_ENV}}\${__mw_result:+:}\${__mw_result}"
  export PATH
  unset __mw_result __mw_ifs __mw_entry
fi
`;

const GENERATED_HEADER = `# 由 MobileWork 自动生成,请勿手工编辑 —— 每次启动都会覆盖。
# 作用:先加载用户自己的 shell 配置,再把预置运行时目录放回 PATH 最前。
# 见 apps/desktop/electron/mobilework/shell-init.mjs`;

/** source 用户真实的同名文件(存在才 source),失败不致命。 */
function sourceUserFile(dirEnv, fileName) {
  return `[ -f "\${${dirEnv}}/${fileName}" ] && . "\${${dirEnv}}/${fileName}"\n`;
}

function zshFiles() {
  return {
    // zsh 对**所有**调用都读 .zshenv;不在这里 prepend,PATH 的最终裁决交给 .zshrc。
    ".zshenv": `${GENERATED_HEADER}\n${sourceUserFile(USER_ZDOTDIR_ENV, ".zshenv")}`,
    ".zprofile": `${GENERATED_HEADER}\n${sourceUserFile(USER_ZDOTDIR_ENV, ".zprofile")}`,
    ".zlogin": `${GENERATED_HEADER}\n${sourceUserFile(USER_ZDOTDIR_ENV, ".zlogin")}`,
    // 唯一的 prepend 点。非交互 zsh **不会**自己 source .zshrc,只有 OpenCode 的脚本
    // 显式 source 它 —— 那正是 cd + eval 之前的最后一步,所以这里的 PATH 是最终值。
    ".zshrc": `${GENERATED_HEADER}\n${sourceUserFile(USER_ZDOTDIR_ENV, ".zshrc")}${ZSH_PREPEND_SNIPPET}`,
  };
}

function bashFiles() {
  return {
    // wrapper 把 HOME 指向本目录,所以 `~/.bash_profile` 命中这里。source 用户的时候
    // 必须把 HOME 临时还原(用户 rc 里的 $HOME 得是真的),之后**再改回托管目录** ——
    // 否则 OpenCode 脚本里的 `source ~/.bashrc` 会命中用户的而不是我们的。
    ".bash_profile": `${GENERATED_HEADER}
__mw_managed_home="\${HOME}"
HOME="\${${USER_HOME_ENV}:-\${HOME}}"
${sourceUserFile(USER_HOME_ENV, ".bash_profile")}HOME="\${__mw_managed_home}"
unset __mw_managed_home
`,
    // OpenCode 脚本 `source ~/.bashrc` 命中这里,是 cd + eval 前的最后一步。
    // 这里把 HOME **永久**还原 —— agent 的命令必须看到真实 HOME。
    ".bashrc": `${GENERATED_HEADER}
HOME="\${${USER_HOME_ENV}:-\${HOME}}"
export HOME
${sourceUserFile(USER_HOME_ENV, ".bashrc")}${BASH_PREPEND_SNIPPET}`,
  };
}

/**
 * bash wrapper。命令工具的 -c 不加载 rc，必须先加载托管初始化且保留原位置参数。
 * OpenCode 的会话 shell 按 **basename** 决定参数形状,所以它必须叫 `bash`,
 * 否则会掉进 `["-c", cmd]` 兜底分支 —— 那条分支不传工作目录。
 */
function bashWrapperScript(bashInitDir) {
  const bashrcSource = `. '${path.join(bashInitDir, ".bashrc").replaceAll("'", "'\\''")}'\n`;
  return `#!/bin/sh
# 由 MobileWork 自动生成,请勿手工编辑。
# OpenCode 命令工具调用 bash -c <cmd>；会话 shell 调用 bash -l -c <script> opencode <cwd>。
# 把 HOME 指向托管目录,让 <script> 里的 \`source ~/.bashrc\` 命中我们的版本;
# 托管 .bashrc 会先还原 HOME、再 source 用户的、最后把预置目录放回 PATH 最前。
if [ -z "\${${USER_HOME_ENV}}" ]; then
  ${USER_HOME_ENV}="\${HOME}"
  export ${USER_HOME_ENV}
fi
# -c 不会自动加载 rc；直接在原命令前加载托管初始化，HOME 不需要临时改写。
if [ "$1" = "-c" ]; then
  shift
  __mw_command='${bashrcSource.replaceAll("'", "'\\''")}'"$1"
  shift
  exec /bin/bash -c "\${__mw_command}" "$@"
fi
HOME=${JSON.stringify(bashInitDir)}
export HOME
exec /bin/bash "$@"
`;
}

/**
 * 幂等地写出托管初始化文件。每次启动都重写,保证脚本内容跟着版本走。
 *
 * @param {{ userDataDir: string }} options
 * @returns {Promise<{ root: string, zshDir: string, bashDir: string, bashWrapper: string }>}
 */
export async function ensureShellInitDir(options) {
  const root = path.join(String(options.userDataDir), SHELL_INIT_DIR_NAME);
  const zshDir = path.join(root, "zsh");
  const bashDir = path.join(root, "bash");
  const bashWrapper = path.join(root, "bash-wrapper", "bash");

  await mkdir(zshDir, { recursive: true });
  await mkdir(bashDir, { recursive: true });
  await mkdir(path.dirname(bashWrapper), { recursive: true });

  await Promise.all([
    ...Object.entries(zshFiles()).map(([name, body]) => writeFile(path.join(zshDir, name), body, "utf8")),
    ...Object.entries(bashFiles()).map(([name, body]) => writeFile(path.join(bashDir, name), body, "utf8")),
    writeFile(bashWrapper, bashWrapperScript(bashDir), "utf8"),
  ]);
  await chmod(bashWrapper, 0o755);

  return { root, zshDir, bashDir, bashWrapper };
}

/**
 * 要并进子进程 env 的键值。
 *
 * `sidecarDirs` 必须与 `enrichedPath` 用的是同一份数组 —— 两处若各算各的,
 * "哪些目录算预置" 就有了两个事实来源。
 *
 * `dirs` 为 null 表示托管目录没写成功 —— 返回空对象,退化成「预置不优先」的旧行为,
 * 而不是让引擎起不来。
 *
 * @param {{
 *   strategy: "zdotdir" | "bash-wrapper" | "none",
 *   dirs: { zshDir: string, bashDir: string, bashWrapper: string } | null,
 *   env: NodeJS.ProcessEnv,
 *   sidecarDirs: string[],
 *   delimiter?: string,
 * }} options
 * @returns {Record<string, string>}
 */
export function shellInitEnv(options) {
  const { strategy, dirs, env, sidecarDirs } = options;
  if (strategy === "none" || !dirs) return {};

  const delimiter = options.delimiter ?? path.delimiter;
  const sidecarPath = sidecarDirs.filter(Boolean).join(delimiter);
  if (!sidecarPath) return {};

  const result = { [SIDECAR_PATH_ENV]: sidecarPath };

  if (strategy === "zdotdir") {
    // 用户可能自己就设了 ZDOTDIR;直接假定 $HOME 会吞掉他们的配置。
    const userZdotdir = String(env.ZDOTDIR ?? "").trim() || String(env.HOME ?? "").trim();
    if (!userZdotdir) return result;
    result[USER_ZDOTDIR_ENV] = userZdotdir;
    result.ZDOTDIR = dirs.zshDir;
    return result;
  }

  // bash-wrapper:HOME 的改写由 wrapper 自己做(它是 OpenCode 直接 exec 的进程),
  // 这里只把真实 HOME 传下去供托管脚本还原,并把 wrapper 路径交给 shell 配置的 pin 逻辑。
  result[BASH_WRAPPER_ENV] = dirs.bashWrapper;
  const userHome = String(env.HOME ?? "").trim();
  if (userHome) result[USER_HOME_ENV] = userHome;
  return result;
}
