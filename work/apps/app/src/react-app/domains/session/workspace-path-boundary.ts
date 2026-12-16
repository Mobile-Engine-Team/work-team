/**
 * 路径归属判定 —— 「这条路径落在哪里」的唯一事实源。
 *
 * 三个消费方共用（此前是实现私有，第二处要用时按 SSOT 提出来）：
 * - `permission-decision`：read/edit 的等级与影响文案（凭据优先于位置）；
 * - `shell-risk`：风险分级里「目标在空间内 / 空间外 / 个人文件夹 / 系统目录 /
 *   整块磁盘」的位置归属，即弹窗影响文案的 `{位置}` 槽位；
 * - `sandbox-trust`：沙箱「信任目录」的受信根范围（工作区目录下所有目录）。
 *
 * 目录身份（分隔符、大小写、verbatim 前缀）一律委托
 * `@openwork/mobilework-paths/directory-identity`，本模块不再自带第二套归一规则。
 */

import {
  directoryComparisonKey,
  directoryWithin,
  normalizedDirectoryPath,
} from "@openwork/mobilework-paths/directory-identity";

export function normalizePathForBoundary(value: string): string {
  // 目录身份 SSOT：先取规范形，再按「路径形态」决定大小写口径——元数据里的路径可能来自
  // 另一平台，所以这里看的是形态（盘符/UNC）而不是当前运行平台。
  const unified = normalizedDirectoryPath(value, { separators: "forward" });
  const windowsShaped = /^[a-zA-Z]:\//.test(unified) || unified.startsWith("//");
  return directoryComparisonKey(value, { separators: "forward", caseSensitive: !windowsShaped });
}

export function isInsideWorkspace(candidate: string, workspaceRoot: string): boolean {
  const normalizedCandidate = normalizePathForBoundary(candidate);
  const normalizedRoot = normalizePathForBoundary(workspaceRoot);
  if (!normalizedCandidate || !normalizedRoot) return false;
  // 两侧都已归一，包含判定只需 sep 前缀比较（不再写第二份 startsWith 规则）。
  return directoryWithin(normalizedCandidate, normalizedRoot, "/", { caseSensitive: true });
}

/** 路径是否「在工作区内的形态」：相对路径（无 `..` 段）直接算在内，绝对路径要求落在根内。 */
export function isWorkspacePattern(pattern: string, workspaceRoot: string | null | undefined): boolean {
  const normalized = normalizeInputPath(pattern, workspaceRoot).trim();
  if (!normalized) return false;
  // `~` 开头是家目录绝对路径，不是相对路径 —— 早期把它当相对路径，等于把
  // `touch ~/Desktop/x`、`cp a ~/x` 这类出空间操作误判成「空间内」。
  if (normalized === "~" || normalized.startsWith("~/")) return false;
  const isAbsolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (normalized.split("/").includes("..")) return false;
  if (!isAbsolute) return true;
  if (!workspaceRoot) return false;
  return isInsideWorkspace(normalized, workspaceRoot);
}

/** 影响文案 `{位置}` 槽位的取值域（用户可见措辞在 i18n，见 shell-impact）。 */
export type PathLocation = "workspace" | "outside" | "personal" | "system" | "disk";

/**
 * 「个人文件夹」具体是哪一类 —— 位置要说真实涉及的那个文件夹，
 * 不能用 SRS 示例句里的「你电脑上「桌面」和「下载」两个文件夹」当固定措辞（那只是示例）。
 * 显示名在 i18n（`session.shell_impact_folder_*`），这里只出类别。
 */
export type PersonalFolderKind =
  | "desktop"
  | "downloads"
  | "documents"
  | "pictures"
  | "movies"
  | "music"
  | "library"
  | "public"
  | "templates";

/**
 * 家目录下算「个人文件夹」的第一段，值是它的类别。中英文写法都收：
 * Windows 中文叫「视频」、macOS 中文叫「影片」/「文稿」，磁盘上的真实名字各平台也不一样
 * （Windows 中文常见 `桌面`/`文档`，macOS 与 Windows 英文版是 `Desktop`/`Documents`）。
 */
const PERSONAL_FOLDERS: Record<string, PersonalFolderKind> = {
  desktop: "desktop",
  downloads: "downloads",
  documents: "documents",
  pictures: "pictures",
  movies: "movies",
  videos: "movies",
  music: "music",
  library: "library",
  public: "public",
  templates: "templates",
  桌面: "desktop",
  下载: "downloads",
  文档: "documents",
  文稿: "documents",
  图片: "pictures",
  影片: "movies",
  视频: "movies",
  音乐: "music",
  资源库: "library",
  公共: "public",
  模板: "templates",
};

/** `C:\Users\Public`、`/Users/Shared` 这类共享账户不是某个人的家目录。 */
const SHARED_HOME_SEGMENTS = new Set(["public", "shared", "default", "default user", "all users"]);

/** OneDrive 会把「桌面 / 文档 / 图片」搬进 `OneDrive`（或 `OneDrive - 组织名`）：这一层不算文件名。 */
const REDIRECTION_SEGMENTS = /^onedrive(?:\s-\s.*)?$/;

/** 系统目录段（首段命中才算系统目录；`~/Library` 属个人，不在表内）。 */
const SYSTEM_SEGMENTS = new Set([
  "etc",
  "usr",
  "bin",
  "sbin",
  "lib",
  "lib64",
  "boot",
  "sys",
  "proc",
  "var",
  "opt",
  "system",
  // macOS 的系统级 /Library（家目录里的 ~/Library 在更早的家目录分支里已归个人）。
  "library",
  "windows",
  "winsxs",
]);

/** Windows 系统目录的完整路径前缀（比较前统一转小写、去掉盘符前的斜杠）。 */
const SYSTEM_PATH_PREFIXES = [
  "c:/windows",
  "c:/program files",
  "c:/program files (x86)",
  "c:/programdata",
];

function segmentsOf(normalizedPath: string): string[] {
  return normalizedPath.split("/").filter(Boolean);
}

/** 去掉 `~` 或家目录前缀，取「家目录之后」的段；非家目录路径返回 null。 */
function homeRelativeSegments(normalizedPath: string): string[] | null {
  if (normalizedPath === "~" || normalizedPath.startsWith("~/")) {
    return stripRedirection(segmentsOf(normalizedPath.slice(1)));
  }
  // 家目录前缀大小写不敏感：目录身份归一在部分形态下保留原大小写（`/Users/…`）。
  const lower = normalizedPath.toLowerCase();
  for (const prefix of ["/users/", "/home/"]) {
    if (lower.startsWith(prefix)) {
      const rest = segmentsOf(lower.slice(prefix.length));
      // 去掉用户名段；共享账户（`/Users/Shared`）不是某个人的家目录。
      if (SHARED_HOME_SEGMENTS.has(rest[0] ?? "")) return null;
      return stripRedirection(rest.slice(1));
    }
  }
  const windowsHome = /^[a-z]:\/users\/([^/]+)(\/.*)?$/.exec(lower);
  if (windowsHome) {
    // 同上：`C:\Users\Public`（共享账户目录）不是某个人的家目录。
    if (SHARED_HOME_SEGMENTS.has(windowsHome[1] ?? "")) return null;
    return stripRedirection(segmentsOf(windowsHome[2] ?? ""));
  }
  return null;
}

/** 家目录里被重定向进去的一层（OneDrive）：判定个人文件夹时要跳过它。 */
function stripRedirection(segments: string[]): string[] {
  return REDIRECTION_SEGMENTS.test(segments[0] ?? "") ? segments.slice(1) : segments;
}

/**
 * Git Bash（MSYS）形态的盘符路径：`/c/Users/me/x` ≡ `C:\Users\me\x`。
 * 只在工作区根是盘符形态（也就是客户端确实在 Windows 上）时才改写 —— 否则 Linux 上
 * 真有一个名为 `c` 的目录时会被误读成盘符。
 */
function toWindowsDriveForm(rawPath: string, workspaceRoot?: string | null): string {
  const rootDrive = workspaceRoot ? driveOf(normalizePathForBoundary(workspaceRoot.replaceAll("\\", "/"))) : null;
  if (!rootDrive) return rawPath;
  const match = /^\/([a-zA-Z])\//.exec(rawPath);
  return match ? `${match[1]}:/${rawPath.slice(3)}` : rawPath;
}

/**
 * `%USERPROFILE%\x` / `$HOME/x` / `$env:USERPROFILE\x` 就是家目录里的路径：
 * 换成 `~` 继续按家目录判（其余 `%VAR%` / `$VAR` 仍然按「证明不了在空间内」处理）。
 */
function homeVariableToTilde(rawPath: string): string {
  const match = /^(?:%userprofile%|\$env:userprofile|\$\{?home\}?)(?=[\\/]|$)/i.exec(rawPath);
  return match ? `~${rawPath.slice(match[0].length)}` : rawPath;
}

/** 位置判定的入口归一：家目录变量形态 + MSYS 盘符形态。 */
function normalizeInputPath(rawPath: string, workspaceRoot?: string | null): string {
  return normalizePathForBoundary(homeVariableToTilde(toWindowsDriveForm(rawPath, workspaceRoot)).replaceAll("\\", "/"));
}

/** 盘符形态：`c:/…`、`c:`（归一可能吃掉尾部斜杠）、盘符根。 */
function driveOf(normalizedPath: string): string | null {
  const match = /^([a-z]):(?:\/|$)/.exec(normalizedPath.toLowerCase());
  return match ? (match[1] ?? null) : null;
}

/** 绝对路径：`/…`、`c:/…`、`c:`（盘符根）。 */
function isAbsolutePath(normalizedPath: string): boolean {
  return normalizedPath.startsWith("/") || driveOf(normalizedPath) !== null;
}

/**
 * 路径归属分类。判定顺序：家目录形态 → 工作区内 → 个人文件夹 → 系统目录 → 其他。
 * 相对路径（不以 `/`、盘符或 `~` 开头）视为在工作区内 —— 相对路径以会话目录为基准
 * 解析，而会话目录就在工作区里。
 */
export function classifyPathLocation(
  rawPath: string,
  workspaceRoot?: string | null,
): PathLocation {
  const normalized = normalizeInputPath(rawPath, workspaceRoot);
  if (!normalized) return "outside";

  // `%TEMP%\x` / `$env:TEMP\x` 这类环境变量前缀在客户端解析不出来：
  // 一律按「证明不了在空间内」处理（早期当成相对路径 → 位置说成「当前空间文件夹」，
  // 甚至让 `mkdir %TEMP%\x` 命中免询问）。
  // `$HOME` / `${DIR}` 同理：说不清取值的展开式也按空间外算（`cp a $DEST` 不能免询问）。
  if (/%[^%/]+%/.test(normalized) || /\$env:/i.test(normalized) || /\$(?:[A-Za-z_{])/.test(normalized)) {
    return "outside";
  }

  const segments = segmentsOf(normalized);
  if (segments.length === 0) {
    // 根：`/` 与盘符根都代表「整块磁盘」。
    return normalized === "/" ? "disk" : "outside";
  }

  // 裸 `~`：整个家目录 —— 按个人文件夹处理（SRS 例：rm -rf ~/Library）。
  if (normalized === "~") return "personal";

  const homeSegments = homeRelativeSegments(normalized);
  const isAbsolute = isAbsolutePath(normalized);
  // 相对路径（含 `~` 之外的写法）落在会话目录下，也就是工作区内。
  if (!isAbsolute && !homeSegments) return "workspace";
  if (isAbsolute && workspaceRoot && isInsideWorkspace(normalized, workspaceRoot)) return "workspace";

  if (homeSegments) {
    if (homeSegments.length > 0) {
      // 只认家目录之后的第一段：`~/桌面/x`、`~/Documents/x` 都是个人文件夹（具体是哪一个
      // 由 personalFolderKind 给），`/Library` 归系统、`~/.ssh` 这类不点名的归空间外。
      const first = homeSegments[0]?.toLowerCase() ?? "";
      if (PERSONAL_FOLDERS[first]) return "personal";
      return "outside";
    }
  }

  const lower = normalized.toLowerCase();
  // 盘符根（`c:` / `c:/`，归一可能吃掉尾部斜杠）= 整块磁盘。
  if (driveOf(normalized) !== null && segments.length === 1) return "disk";
  // 完整路径前缀比较：去掉盘符前的斜杠，`/c:/windows` 与 `c:/windows` 都能命中。
  const prefixProbe = lower.startsWith("/") && driveOf(lower.slice(1)) !== null ? lower.slice(1) : lower;
  if (SYSTEM_PATH_PREFIXES.some((prefix) => prefixProbe.startsWith(prefix))) return "system";
  if (SYSTEM_SEGMENTS.has((segments[0] ?? "").toLowerCase())) return "system";
  return "outside";
}

/** 「个人文件夹」引用：影响文案要说清是哪一个、以及目标是不是就指这个文件夹本身。 */
export type PersonalFolderRef = {
  kind: PersonalFolderKind;
  /** 路径是不是就指该文件夹本身（`~/下载`、`~/Downloads/` 是，`~/下载/x` 不是）。 */
  itself: boolean;
  /**
   * 磁盘上的原名 —— 仅当它是本地化写法（中文）时给出：`视频`（Windows 中文）、`影片`（macOS 中文）
   * 各平台叫法不同，照抄用户自己的名字最准；英文名（`Desktop`）交给 i18n 按界面语言说。
   */
  localizedName?: string;
};

/**
 * 解出目标落在哪个个人文件夹里：`~/Downloads/x` → downloads。
 * 裸 `~`、家目录下的其它目录（`~/.ssh`）、共享账户目录都返回 null（文案退回通用说法）。
 */
export function personalFolderRef(
  rawPath: string,
  workspaceRoot?: string | null,
): PersonalFolderRef | null {
  const normalized = normalizeInputPath(rawPath, workspaceRoot);
  if (!normalized) return null;
  const homeSegments = homeRelativeSegments(normalized);
  const first = homeSegments?.[0] ?? "";
  const kind = PERSONAL_FOLDERS[first.toLowerCase()];
  if (!kind) return null;
  return {
    kind,
    itself: homeSegments?.length === 1,
    localizedName: isLocalizedName(first) ? first : undefined,
  };
}

/** 中文等本地化写法（含非 ASCII 字符）才算「照抄原名」，英文名走 i18n。 */
function isLocalizedName(segment: string): boolean {
  return /[^\x00-\x7F]/.test(segment);
}
