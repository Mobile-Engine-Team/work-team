/**
 * 远端交付物预览：仅接受绝对 HTTP(S) URL。
 * 工作区文件通过已核验的 OpenTarget 与服务端文件接口读取。
 */
import { spreadsheetFamilyForPath } from "./spreadsheet-family";

export type FilePreviewKind = "image" | "video" | "audio" | "pdf" | "office" | "html" | "text" | "mindmap" | "other";

export interface FilePreviewTarget {
  /** Resolved URL of the deliverable. */
  url: string;
  /** Display name (defaults to the URL basename). */
  name: string;
  /**
   * Render the URL as a live web page in an `<iframe>` regardless of its
   * extension. Set for `result_url` deliverables (a link, not a file).
   */
  asWebpage?: boolean;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
};
const VIDEO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  ogv: "video/ogg",
};
const AUDIO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
};
const IMAGE_EXTS = Object.keys(IMAGE_MIME);
const VIDEO_EXTS = Object.keys(VIDEO_MIME);
const AUDIO_EXTS = Object.keys(AUDIO_MIME);
const OFFICE_EXTS = ["doc", "docx", "docm", "ppt", "pptx", "pptm", "pot", "potx", "xls", "xlsx", "xlsm", "xlsb", "odt", "odp", "ods"];
const HTML_EXTS = ["html", "htm"];
const MARKMAP_EXTS = ["markmap"];
const TEXT_EXTS = ["md", "markdown", "mdx", "txt", "log", "csv", "tsv", "json", "jsonc", "yaml", "yml", "toml", "xml", "srt", "vtt"];

function fileExtension(url: string): string {
  const path = url.split(/[?#]/)[0] ?? url;
  const base = path.split("/").filter(Boolean).pop() ?? path;
  const index = base.lastIndexOf(".");
  return index >= 0 ? base.slice(index + 1).toLowerCase() : "";
}

/** 原生标签预览（img / video / audio / pdf iframe）创建 blob 时用的 MIME。 */
export type NativeMediaPreviewKind = "pdf" | "image" | "video" | "audio";

const NATIVE_MIME_FALLBACK: Record<NativeMediaPreviewKind, string> = {
  pdf: "application/pdf",
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
};

function mimeFromTable(table: Record<string, string>, paths: string[], fallback: string): string {
  for (const path of paths) {
    const ext = fileExtension(path);
    const mime = ext ? table[ext] : undefined;
    if (mime) return mime;
  }
  return fallback;
}

/**
 * 远端文件 URL 可能无扩展名，MIME 优先取展示名，再回退 URL。
 * PDF 固定 `application/pdf`，否则 Chromium PDFium 不接管。
 */
export function previewBlobMime(kind: NativeMediaPreviewKind, ...paths: string[]): string {
  if (kind === "pdf") return "application/pdf";
  if (kind === "image") return mimeFromTable(IMAGE_MIME, paths, NATIVE_MIME_FALLBACK.image);
  if (kind === "video") return mimeFromTable(VIDEO_MIME, paths, NATIVE_MIME_FALLBACK.video);
  return mimeFromTable(AUDIO_MIME, paths, NATIVE_MIME_FALLBACK.audio);
}

export function fileNameFromUrl(url: string): string {
  const path = url.split(/[?#]/)[0] ?? url;
  try {
    return decodeURIComponent(path.split("/").filter(Boolean).pop() ?? url);
  } catch {
    return path.split("/").filter(Boolean).pop() ?? url;
  }
}

/**
 * 工作区幻灯片路径 → 服务端转换产物（PDF）的下载文件名：原 basename 去掉
 * 扩展名后拼 `.pdf`（`reports/汇报.pptx` → `汇报.pdf`；无扩展名直接追加）。
 */
export function slidePdfDownloadName(workspacePath: string): string {
  const base = fileNameFromUrl(workspacePath);
  const ext = fileExtension(base);
  const stem = ext ? base.slice(0, -(ext.length + 1)) : base;
  return `${stem}.pdf`;
}

export function isAbsoluteHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function resultFilePreviewUrl(value: string): string | null {
  const trimmed = value.trim();
  return isAbsoluteHttpUrl(trimmed) ? trimmed : null;
}

export function resolveMarkdownPreviewUrl(value: string, sourceUrl: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "#";
  if (trimmed.startsWith("#")) return trimmed;

  try {
    const parsed = new URL(trimmed);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) return trimmed;
    return "#";
  } catch {
    // Continue below: relative URLs are resolved from the markdown file itself.
  }

  try {
    const resolved = new URL(trimmed, sourceUrl);
    if (["http:", "https:"].includes(resolved.protocol)) return resolved.href;
  } catch {
    // Fall through to the same safe fallback used for rejected protocols.
  }
  return "#";
}

const FILE_TYPE_LABELS: Record<string, string> = {
  pdf: "PDF",
  doc: "Word",
  docx: "Word",
  docm: "Word",
  xls: "Excel",
  xlsx: "Excel",
  xlsm: "Excel",
  xlsb: "Excel",
  ppt: "PPT",
  pptx: "PPT",
  pptm: "PPT",
  md: "Markdown",
  markdown: "Markdown",
  mdx: "Markdown",
  markmap: "脑图",
  html: "HTML",
  htm: "HTML",
  txt: "TXT",
  csv: "CSV",
  json: "JSON",
  jsonc: "JSON",
  yaml: "YAML",
  yml: "YAML",
  log: "LOG",
};

/** 文件的展示类型名：按扩展名映射到具体名称（PDF/Word/Excel/PPT/Markdown/HTML/TXT…）；未映射的扩展名显示大写形式，无扩展名显示「文件」。 */
export function fileTypeLabel(url: string): string {
  const ext = fileExtension(url);
  if (!ext) return "文件";
  return FILE_TYPE_LABELS[ext] ?? ext.toUpperCase();
}

export function classifyFilePreview(url: string): FilePreviewKind {
  const ext = fileExtension(url);
  if (IMAGE_EXTS.includes(ext)) return "image";
  if (VIDEO_EXTS.includes(ext)) return "video";
  if (AUDIO_EXTS.includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (OFFICE_EXTS.includes(ext)) return "office";
  if (HTML_EXTS.includes(ext)) return "html";
  if (MARKMAP_EXTS.includes(ext)) return "mindmap";
  if (TEXT_EXTS.includes(ext)) return "text";
  return "other";
}

export function isMarkdownPreview(url: string): boolean {
  return ["md", "markdown", "mdx"].includes(fileExtension(url));
}

export function isMarkmapPreview(url: string): boolean {
  return MARKMAP_EXTS.includes(fileExtension(url));
}

/**
 * Sub-classification of an `office` file by the local renderer that can handle
 * it (see `../panel/workbench-panel.tsx`):
 * - `sheet`  → ExcelJS in-browser table render (OOXML `.xlsx/.xlsm` only)
 * - `doc`    → docx-preview (OOXML `.docx/.docm` only)
 * - `slide`  → pptx-preview (OOXML `.pptx/.pptm` only)
 * - `legacy` → no local renderer (binary `.xls/.doc/.ppt`, `.xlsb`, ODF …) →
 *   fall back to the Microsoft online viewer (`officeViewerUrl`).
 */
export type OfficeFamily = "sheet" | "doc" | "slide" | "legacy";

// 表格族判定收敛到 spreadsheet-family.ts（SSOT）；此处只消费 `local` 一档（本地可渲染）。
const DOC_LOCAL_EXTS = ["docx", "docm"];
const SLIDE_LOCAL_EXTS = ["pptx", "pptm"];

export function officeFamily(url: string): OfficeFamily {
  const ext = fileExtension(url);
  if (spreadsheetFamilyForPath(url) === "local") return "sheet";
  if (DOC_LOCAL_EXTS.includes(ext)) return "doc";
  if (SLIDE_LOCAL_EXTS.includes(ext)) return "slide";
  return "legacy";
}

/** Delimiter for tabular text (csv/tsv), or null if the file isn't tabular. */
export function csvDelimiter(url: string): "," | "\t" | null {
  const ext = fileExtension(url);
  if (ext === "csv") return ",";
  if (ext === "tsv") return "\t";
  return null;
}

/**
 * Microsoft Office Online embed viewer — renders doc/ppt/xls families that
 * browsers can't display natively. Requires the source URL to be publicly
 * reachable (微软服务器需能直连该地址).
 */
export function officeViewerUrl(url: string): string {
  return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}`;
}
