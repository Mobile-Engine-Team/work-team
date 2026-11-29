/**
 * 目录身份（「两个路径是否同一个目录」）的唯一判定口径。
 *
 * 实现与取舍见 `directory-identity.mjs` 与 `docs/designs/cold-hot-session-port.md` §3.28。
 * 本模块**不依赖任何模块**（含 node builtin），可在渲染层与插件 bundle 中安全引用。
 */

export type DirectoryPathSeparators = "platform" | "forward";

export type DirectoryPathOptions = {
  /** 运行时平台（`darwin` / `win32` / `linux` …）。缺省读 `process.platform`；浏览器下按「区分大小写」处理。 */
  platform?: string;
  /** `"platform"`（缺省，仅 win32 统一 `\`→`/`）或 `"forward"`（任何平台都统一成 `/`）。 */
  separators?: DirectoryPathSeparators;
};

export type DirectoryComparisonOptions = DirectoryPathOptions & {
  /** 显式覆盖平台缺省的大小写口径（调用方自己以 `caseSensitive` 为参数时用）。 */
  caseSensitive?: boolean;
  /**
   * 注入的「磁盘真实大小写」解析器（如 {@link onDiskDirectorySpellingBestEffort} 的 fs 绑定）。
   * 有它时两侧都先重拼成磁盘拼写——Linux 这类大小写敏感平台靠它对齐，而不是靠折叠大小写。
   */
  spelling?: (path: string) => string;
};

export type DirectoryWithinOptions = DirectoryComparisonOptions & {
  /** 注入的归一化/符号链接解析函数；两侧都会过它。 */
  realpath?: (path: string) => string;
  /** 未命中时以原始 `directory` 回调（告警用，不改变返回值）。 */
  onMismatch?: (directory: string) => void;
};

/** macOS 默认卷与 Windows 不区分大小写；Linux 与未知平台按区分大小写处理。 */
export declare function directoryComparisonIsCaseSensitive(platform?: string): boolean;

/** 逐层重拼成磁盘真实大小写（readdir 注入）；任一层读不到就整条保持原拼写。只处理 POSIX 绝对路径。 */
export declare function onDiskDirectorySpellingBestEffort(
  input?: string | null,
  readdir?: (
    directory: string,
    options?: { refresh?: boolean },
  ) => readonly string[],
): string;

/** 去掉 `\\?\` / `//?/` 扩展长度前缀；UNC 归一回 `\\server\share`，盘符归一回 `C:\...`。 */
export declare function stripWindowsVerbatimPrefix(input: string): string;

/** 规范形：剥扩展前缀、按需统一分隔符、剥尾分隔符；不折叠大小写。空输入返回 `""`。 */
export declare function normalizedDirectoryPath(
  input?: string | null,
  options?: DirectoryPathOptions,
): string;

/** 身份键：规范形 + 按大小写口径折叠。比较「两个路径是否同一目录」时用它。 */
export declare function directoryComparisonKey(
  input?: string | null,
  options?: DirectoryComparisonOptions,
): string;

/**
 * `x-opencode-directory` 的头值编码：非 ASCII 走百分号编码（否则 fetch 构造 Headers 就抛
 * ByteString 错），win32 先把 `\` 换成 `/`。空输入返回 `""`（调用方据此决定不设该头）。
 */
export declare function encodeOpencodeDirectoryHeader(directory?: string | null): string;

/** `x-opencode-directory` 的头值解码；只在确实像百分号编码时解码，失败原样返回。 */
export declare function decodeOpencodeDirectoryHeader(value?: string | null): string;

/** 按调用方给的 `sep` 循环剥尾分隔符（`sep` 可为 `"\\"`）。 */
export declare function stripTrailingSeparator(input: string, sep: string): string;

/** `directory` 是否等于 `root` 或落在其子树内（`sep` 前缀比较，防兄弟目录误配）。 */
export declare function directoryWithin(
  directory: string | null | undefined,
  root: string,
  sep: string,
  options?: DirectoryWithinOptions,
): boolean;

/** `roots` 中最具体（归一化后最长）的包含者下标；没有返回 -1。空串根不参与。 */
export declare function findLongestOwningIndex(
  directory: string | null | undefined,
  roots: readonly (string | null | undefined)[],
  sep: string,
  options?: DirectoryWithinOptions,
): number;

/** 同 {@link findLongestOwningIndex}，返回命中的根；没有返回 `null`。 */
export declare function findLongestOwningRoot(
  directory: string | null | undefined,
  roots: readonly (string | null | undefined)[],
  sep: string,
  options?: DirectoryWithinOptions,
): string | null;
