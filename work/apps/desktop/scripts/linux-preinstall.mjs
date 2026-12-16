/**
 * 物化 Linux 安装前脚本（deb 的 preinst）。
 *
 * 背景：dpkg / rpm 就地替换安装目录，不会收掉运行中的旧进程；旧进程继续持有窗口与
 * 引擎锁，用户以为升级生效、实际仍在跑旧代码。运行期已有单实例锁握手兜底
 * （electron/mobilework/upgrade-restart.mjs），但它只对"升级前版本已带该字段"的跃迁
 * 生效，从更老的装机升上来这一次必然失效，故在安装期补一道。
 *
 * 环境隔离靠两件事：物化时按 MOBILEWORK_ENV 写死本环境安装目录；执行时再用安装目录内
 * 的 appCode 与包名交叉校验。prod 与 uat 可并排安装，绝不能互相清理。
 *
 * 为什么物化而不是用配置模板：fpm 的 `--before-install` 是透传给 fpm 的原始参数，
 * 不走 electron-builder 的模板替换（`${...}` 不会被展开，见 FpmTarget 的
 * `use(options.fpm, it => args.push(...it))`），所以脚本里的路径必须在构建期写死。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const { linuxInstallDir } = createRequire(import.meta.url)("../electron/app-identity.cjs");

/** 模板（受版本控制，可读可评审）。 */
export const LINUX_PREINSTALL_TEMPLATE = "build/linux-preinstall.template.sh";
/** 生成产物（gitignore；缺了就让打包直接失败，绝不静默沿用上一次环境的文件）。 */
export const LINUX_PREINSTALL_OUTPUT = "build/linux-preinstall.sh";

/** 物化结果里允许出现的占位符；漏替换即报错。 */
const PLACEHOLDER_PATTERN = /@MW_[A-Z_]+@/g;

/**
 * @param {string} template 模板全文
 * @param {{ env: string, packageName: string, executableName: string }} identity
 *   取自 electron/app-identity.cjs 的 AppIdentity（与应用身份同一事实来源）。
 * @returns {string} 可直接嵌入安装包的 preinst 脚本
 */
export function renderLinuxPreinstall(template, identity) {
  const installDir = linuxInstallDir(identity);
  const rendered = template
    .replaceAll("@MW_ENV@", identity.env)
    .replaceAll("@MW_PACKAGE_NAME@", identity.packageName)
    .replaceAll("@MW_INSTALL_DIR@", installDir);
  const leftovers = rendered.match(PLACEHOLDER_PATTERN);
  if (leftovers) {
    throw new Error(`linux-preinstall 模板存在未替换的占位符：${leftovers.join(", ")}`);
  }
  return rendered;
}

/**
 * @param {string} desktopRoot apps/desktop 绝对路径
 * @param {{ env: string, packageName: string, executableName: string }} identity
 * @returns {{ outputPath: string, installDir: string }}
 */
export function materializeLinuxPreinstall(desktopRoot, identity) {
  const templatePath = resolve(desktopRoot, LINUX_PREINSTALL_TEMPLATE);
  const outputPath = resolve(desktopRoot, LINUX_PREINSTALL_OUTPUT);
  const rendered = renderLinuxPreinstall(readFileSync(templatePath, "utf8"), identity);
  // 维护脚本必须用 LF：CRLF 会让 Linux 端 bash 报 `$'\r': 未找到命令` 并以状态 2 退出，
  // 进而让 dpkg -i 在 preinst 阶段失败：安装直接中止，现象是「没有那个文件或目录」。
  writeFileSync(outputPath, rendered.replace(/\r\n/g, "\n"), "utf8");
  return { outputPath, installDir: linuxInstallDir(identity) };
}

/** fpm 的卸载前钩子同样不替换变量，复用安装脚本的身份与占位符校验。 */
export function materializeLinuxPreremove(desktopRoot, identity) {
  const template = readFileSync(resolve(desktopRoot, 'build/linux-before-remove.template.sh'), 'utf8');
  const outputPath = resolve(desktopRoot, 'build/linux-before-remove.sh');
  writeFileSync(outputPath, renderLinuxPreinstall(template, identity), 'utf8');
  return outputPath;
}
