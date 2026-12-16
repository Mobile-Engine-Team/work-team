/**
 * 归档格式与压缩参数：格式常量、按组件/平台的 7z 参数表、扩展名推导。
 *
 * 叶子模块：不 import 本项目其它模块，只读 process.env / process.platform，
 * 供 sidecar-archives.mjs 与 archive-7z.mjs、extract-state.mjs 共用。
 */

/**
 * 归档格式：7z（LZMA2，体积优先）或 tar.gz（gzip）。
 * 默认 7z：同内容下 7z/LZMA2 的产物明显小于 tar.gz（具体比例随组件内容变化），
 * 解压程序随包自带。要 gzip 口径时显式设 MOBILEWORK_ARCHIVE_FORMAT=tar.gz。
 */
export const ARCHIVE_FORMAT_TAR_GZ = "tar.gz";
export const ARCHIVE_FORMAT_7Z = "7z";
/** 组件级参数表切到 xz 容器时，运行期按扩展名识别出来的格式。 */
export const ARCHIVE_FORMAT_XZ = "xz";

export function resolveArchiveFormat(value = process.env.MOBILEWORK_ARCHIVE_FORMAT) {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === ARCHIVE_FORMAT_TAR_GZ || normalized === "targz" || normalized === "gzip") {
    return ARCHIVE_FORMAT_TAR_GZ;
  }
  return ARCHIVE_FORMAT_7Z;
}

export function archiveFileExtension(format) {
  if (format === ARCHIVE_FORMAT_7Z) return "7z";
  if (format === ARCHIVE_FORMAT_XZ) return ARCHIVE_FORMAT_XZ;
  return "tar.gz";
}

/**
 * 7z 模式下各组件（sidecar 与 resource 同名键共用）的 7-Zip 参数表，按平台取值，
 * 缺该平台时回落到 default。本版默认 7z + LZMA2 大字典（-mfb=273 且保持 solid），
 * 字典大小按平台分叉：Linux/macOS 256m，Windows 64m（32 位 7zr.exe 的限制，见下）。
 *
 * xz 档位是后续可选项，本版默认不启用：7-Zip 的 xz 是单文件容器，`7zz a -txz` 不接受目录，
 * 直接报 E_INVALIDARG；用 tar 打包会解引用符号链接、载荷翻倍，同内容下 xz 反而比 7z 档位大。
 * 因此 xz 档位的载荷必须是「GNU tar 打的、保留符号链接的 tar」，解压也要两步（见 extractArchiveSync）。
 * 参数里写 `-txz` 即选中 xz 档位；启用示例：
 *   MOBILEWORK_ARCHIVE_PARAMS_PYTHON="-txz -mx=9"（需要同时确认目标平台运行期能解，见上）
 *
 * 覆盖：MOBILEWORK_ARCHIVE_PARAMS_<组件名大写、非字母数字换下划线>，空白分隔。
 * 只影响 7z 模式；MOBILEWORK_ARCHIVE_FORMAT 不是 7z 时参数表不参与（仍走 tar.gz 单档）。
 */
export const LZMA2_MAX_PARAMS = ["-t7z", "-m0=lzma2", "-mx=9", "-md=256m", "-mfb=273", "-ms=on", "-mmt=on"];
// Windows 档位：随包解压程序是 7zr.exe（32 位进程），256 MB 字典在 32 位地址空间里过不去，
// 出包时表现为 7z 直接失败；64 MB 字典对各组件的压缩率影响在 1% 量级。
// Linux/macOS 的 256m 保持不变（那边的 7zz 是 64 位）。
const LZMA2_WIN32_PARAMS = ["-t7z", "-m0=lzma2", "-mx=9", "-md=64m", "-mfb=273", "-ms=on", "-mmt=on"];

export const ARCHIVE_COMPRESSION = {
  python: { win32: LZMA2_WIN32_PARAMS, default: LZMA2_MAX_PARAMS },
  node: { win32: LZMA2_WIN32_PARAMS, default: LZMA2_MAX_PARAMS },
  libreoffice: { win32: LZMA2_WIN32_PARAMS, default: LZMA2_MAX_PARAMS },
  presets: { win32: LZMA2_WIN32_PARAMS, default: LZMA2_MAX_PARAMS },
  "opencode-plugin-seed": { win32: LZMA2_WIN32_PARAMS, default: LZMA2_MAX_PARAMS },
};

export function archiveParamsEnvKey(name) {
  return `MOBILEWORK_ARCHIVE_PARAMS_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export function resolveArchiveParams(name, { platform = process.platform, env = process.env } = {}) {
  const override = env?.[archiveParamsEnvKey(name)];
  if (typeof override === "string" && override.trim()) {
    return override.trim().split(/\s+/);
  }
  const table = ARCHIVE_COMPRESSION[name];
  return table?.[platform] ?? table?.default ?? LZMA2_MAX_PARAMS;
}

/** 归档扩展名由参数里的 `-t<格式>` 决定，认不出来时按 7z 处理。 */
export function archiveParamsExtension(params) {
  const type = params?.find((arg) => /^-t\w/.test(arg))?.slice(2);
  if (type === ARCHIVE_FORMAT_XZ) return ARCHIVE_FORMAT_XZ;
  if (type === "tar") return "tar";
  if (type === "gzip") return "gz";
  if (type === "bzip2") return "bz2";
  return "7z";
}

/** 某个组件归档的扩展名：7z 模式看参数表，其它模式沿用格式自身的扩展名。 */
export function archiveExtensionForComponent(name, { format = resolveArchiveFormat(), platform = process.platform, env = process.env } = {}) {
  if (format !== ARCHIVE_FORMAT_7Z) return archiveFileExtension(format);
  return archiveParamsExtension(resolveArchiveParams(name, { platform, env }));
}
