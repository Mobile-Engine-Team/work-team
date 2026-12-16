import type { FilePartInput } from "@opencode-ai/sdk/v2/client";

// 引号内保留合法的空格和中文标点；未引用的路径在正文标点处结束。
// 未引用的 Windows 盘符路径例外地允许含空格：空格只有在「其后仍能接出路径分隔
// 符」时才算路径内部字符（`D:\0 RPA产品运营\000 党建领域\…` 整段命中），否则在
// 空格处截断（`…\数据 这里面有…` 的正文不被吞进路径）。局限：末段本身含空格且
// 后面再无分隔符时（`D:\0 RPA产品运营 转写`）仍会截断——无引号路径的空格天然有
// 歧义，该残例由引擎的「Did you mean」建议兜底，模型可自行恢复。
const FIRST_LINE_LOCAL_PATH_RE = /(["'`])((?:file:\/\/|~\/|[A-Za-z]:[\\/]|\/)[^\r\n]*?)\1|(?:file:\/\/[^\s"'`<>，。；：！？、（）【】“”‘’]+|~\/[^\s"'`<>，。；：！？、（）【】“”‘’]+|[A-Za-z]:[\\/](?:[^\s"'`<>，。；：！？、（）【】“”‘’]+(?:[ \t](?=(?:[^\s"'`<>，。；：！？、（）【】“”‘’]+[ \t]+)*[^\s"'`<>，。；：！？、（）【】“”‘’]+[\\/]))?)+|(?<![:/])\/[A-Za-z0-9._~+%/-]*[\/.][A-Za-z0-9._~+%/-]*)/g;
const TRAILING_PUNCTUATION_RE = /[),.;:]+$/;

function stripTrailingPunctuation(value: string) {
  return value.replace(TRAILING_PUNCTUATION_RE, "");
}

function hasPathBoundary(line: string, start: number) {
  if (start <= 0) return true;
  return /[\s("'`[（【“‘：，；。！？、]/.test(line[start - 1] ?? "");
}

function safeDecodeURIComponent(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * `file://` URL → 路径（逐段百分号解码，Windows 盘符保留前导 `/`）；非 file: 协议
 * 或解析失败返回空串。与 {@link toFileUrl} 互逆：气泡里的文件卡片用它把
 * part.url 还原成路径，再按后缀匹配已核验的产物目标。
 */
export function normalizeFileUri(value: string) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "file:") return "";
    const pathname = safeDecodeURIComponent(parsed.pathname);
    if (!pathname) return "";
    if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") {
      return `//${parsed.hostname}${pathname}`;
    }
    return pathname;
  } catch {
    return "";
  }
}

function homeFromWorkspaceRoot(workspaceRoot: string) {
  const normalized = workspaceRoot.trim().replace(/\\/g, "/");
  const macMatch = normalized.match(/^(\/Users\/[^/]+)(?:\/|$)/);
  if (macMatch) return macMatch[1] ?? "";
  const linuxMatch = normalized.match(/^(\/home\/[^/]+)(?:\/|$)/);
  if (linuxMatch) return linuxMatch[1] ?? "";
  return "";
}

function toAbsolutePath(value: string, workspaceRoot: string) {
  if (/^file:\/\//i.test(value)) return normalizeFileUri(value);
  if (value.startsWith("~/")) {
    const home = homeFromWorkspaceRoot(workspaceRoot);
    return home ? `${home}/${value.slice(2)}` : "";
  }
  // Windows 工作区里的裸 /path 是接口路径等正文，不是可供引擎读取的绝对文件路径。
  if (value.startsWith("/")) return /^[A-Za-z]:[\\/]/.test(workspaceRoot.trim()) ? "" : value;
  if (/^[A-Za-z]:[\\/]/.test(value)) return value.replace(/\\/g, "/");
  return "";
}

function filenameFromPath(value: string) {
  const normalized = value.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? "file";
}

function encodeFilePath(path: string) {
  return path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
}

/**
 * 拼 file:// URL 的统一入口：反斜杠归一为 `/`、逐段 encodeURIComponent（中文/空格安全）、
 * Windows 盘符路径补成 `file:///C:/...`（驱动器冒号保持不编码，供 server fileURLToPath 解析）。
 */
export function toFileUrl(path: string) {
  const normalized = path.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(normalized)) return `file:///${encodeFilePath(normalized).replace(/^([A-Za-z])%3A/, "$1:")}`;
  return `file://${encodeFilePath(normalized)}`;
}

export function firstLineLocalFileParts(text: string, workspaceRoot: string): FilePartInput[] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const parts: FilePartInput[] = [];
  const seen = new Set<string>();

  for (const match of firstLine.matchAll(FIRST_LINE_LOCAL_PATH_RE)) {
    if (!hasPathBoundary(firstLine, match.index ?? 0)) continue;
    const raw = match[2] ?? stripTrailingPunctuation(match[0]);
    const absolute = toAbsolutePath(raw, workspaceRoot);
    if (!absolute || seen.has(absolute)) continue;
    seen.add(absolute);
    parts.push({
      type: "file",
      mime: "text/plain",
      url: toFileUrl(absolute),
      filename: filenameFromPath(raw),
    });
  }

  return parts;
}
