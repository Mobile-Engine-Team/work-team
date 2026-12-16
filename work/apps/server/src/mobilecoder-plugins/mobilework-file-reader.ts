/**
 * MobileWork `read_document` tool — 将 Office/PDF 文件转换为 Markdown 文本。
 *
 * 支持格式：.docx（mammoth）、.doc（word-extractor）、.xlsx/.xls（xlsx/SheetJS）、
 * .pptx（fflate + XML）、.ppt（cfb + MS-PPT 记录遍历）、.pdf（pdfjs-dist）、.md（直接读取）。
 *
 * 全部使用纯 JS 库，零原生依赖，可被 bun build 完整打包。
 *
 * 注意：本文件是 opencode 插件入口，**只能导出插件函数本身**——引擎的 legacy 加载器会把
 * 入口模块命名空间里的每个 export 都当插件入口、拿 PluginInput 调用一遍。helper 一律放
 * 兄弟模块（如 `file-reader-pdf-core.ts`），契约由 plugin-entry-exports.test.ts
 * 守护。2026-09-14 实测教训：3 个 PDF helper 曾直接从入口导出，`isPdfTextQualityGood(pluginInput)`
 * 在 `text.trim` 上抛错 → 每次实例加载都写一条假的 `failed to load plugin`（把真正的加载失败
 * 淹掉），`parsePdfWithPdftotext(pluginInput)` 还会带着错误入参真去跑一次 pdftotext。工具本身
 * 仍会注册，但日志可信度和加载期副作用都不该这样消耗；非函数 export 更会让整个模块不被加载。
 */

import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { isPdftotextAvailable, parsePdfWithPdftotext, isPdfTextQualityGood } from "./file-reader-pdf-core.js";
import { resolveHealedInboxPath, resolveInboxPath, resolveSourcePath } from "./tool-source-path.js";
import * as mammoth from "mammoth";
// mammoth 的 convertToMarkdown 运行时存在但类型声明未导出
type MammothResult = { value: string; messages: Array<{ type: string; message: string; error?: Error }> };
type MammothWithMarkdown = typeof mammoth & {
  convertToMarkdown(input: { buffer: Buffer } | { path: string }, options?: Record<string, unknown>): Promise<MammothResult>;
};
const mammothMd = mammoth as MammothWithMarkdown; // eslint-disable-line @typescript-eslint/consistent-type-assertions
import * as fflate from "fflate";
// pdfjs-dist 必须懒加载：legacy build 的模块顶层有 `new DOMMatrix()` 等浏览器全局
// 引用（display/canvas.js 的 SCALE_MATRIX），静态 import 会在插件加载期直接抛
// ReferenceError——宿主是打包态 opencode sidecar（无 DOMMatrix 的旧 bun 运行时）时
// 整个插件加载失败，read_document 根本注册不上。懒加载 + 下方占位把求值推迟到
// 首次解析 PDF 时，插件加载路径完全不碰 pdfjs。
type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
import * as XLSX from "xlsx";
import WordExtractor from "word-extractor";
import * as cfb from "cfb";
import { z } from "zod";

// ── 类型定义 ──

type OpenCodeContext = {
  agent?: string;
  sessionID?: string;
  messageID?: string;
  directory?: string;
  worktree?: string;
};

/**
 * 插件工厂入参（opencode PluginInput 的最小结构）。`directory` 是实例目录，也就是该实例
 * 里会话的 CWD —— 与 mobilework-result-file 取 outbox 根的口径一致。
 */
type PluginInput = {
  directory?: string;
  worktree?: string;
};

type ToolExecuteBeforeHook = {
  tool: string;
  sessionID: string;
  callID?: string;
};

type ToolExecuteBeforeOutput = {
  args?: Record<string, unknown>;
};

/**
 * 读取类工具的路径参数名。内置 read 在 v1.16.2 的入参实测为 `filePath`（tool part 的
 * input 原文），`path` 作别名兜底；read_document 见下方的 zod schema。
 */
const FILE_PATH_ARG_KEYS: Record<string, readonly string[]> = {
  read: ["filePath", "path"],
  read_document: ["file_path"],
};

// ── 常量 ──

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
const MAX_OUTPUT_SIZE = 500_000; // 500KB 输出上限

const SUPPORTED_EXTENSIONS = [".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".pdf", ".md"] as const;

const SUPPORTED_EXTENSIONS_HELP = SUPPORTED_EXTENSIONS.join(" ");

// ── 工具 schema ──

const readDocumentArgsSchema = z.object({
  file_path: z.string().describe("文件路径（工作区相对路径或绝对路径）"),
  sheet_name: z.string().optional().describe("Excel 工作表名（可选，不传则解析全部）"),
  start_page: z.number().int().min(1).optional().describe("起始页码/幻灯片号（从 1 开始，可选）"),
  end_page: z.number().int().min(1).optional().describe("结束页码/幻灯片号（可选，不传则读到末尾）"),
});

// ── 解析器 ──

async function parseDocx(buf: Buffer): Promise<string> {
  const result = await mammothMd.convertToMarkdown(
    { buffer: buf },
    {
      convertImage: mammoth.images.imgElement((image) => {
        return image.read().then((imageBuffer) => {
          return {
            src: `data:${image.contentType};base64,${imageBuffer.toString("base64")}`,
          };
        });
      }),
    },
  );
  if (result.messages.length > 0) {
    const warnings = result.messages
      .map((m: MammothResult["messages"][number]) => `[${m.type}] ${m.message}`)
      .join("\n");
    return `> ⚠️ 转换警告：\n> ${warnings.replace(/\n/g, "\n> ")}\n\n${result.value}`;
  }
  return result.value;
}

/** 旧版二进制 .doc（Word 97-2003 OLE2）。word-extractor 输出平面文本，无格式层级。 */
async function parseDoc(buf: Buffer): Promise<string> {
  const extractor = new WordExtractor();
  const doc = await extractor.extract(buf);
  const body = doc.getBody().trim();
  if (!body) return "Word 文件中未提取到文本内容。";

  const parts = [body];
  const footnotes = doc.getFootnotes().trim();
  if (footnotes) parts.push(`## 脚注\n\n${footnotes}`);
  const textboxes = doc.getTextboxes().trim();
  if (textboxes) parts.push(`## 文本框\n\n${textboxes}`);
  return parts.join("\n\n");
}

async function parseExcel(buf: Buffer, sheetName?: string): Promise<string> {
  const workbook = XLSX.read(buf, { type: "buffer" });
  const sheetNames = sheetName
    ? workbook.SheetNames.filter((n) => n === sheetName)
    : workbook.SheetNames;

  if (sheetNames.length === 0) {
    return sheetName
      ? `工作表 "${sheetName}" 不存在。可用工作表：${workbook.SheetNames.join("、")}`
      : "工作簿中没有工作表。";
  }

  const parts: string[] = [];
  for (const name of sheetNames) {
    const sheet = workbook.Sheets[name];
    const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false, strip: true });
    const lines = csv.trim().split("\n");
    if (lines.length === 0) continue;

    // 尝试将 CSV 转为 Markdown 表格
    const rows = lines.map((line) =>
      line.split(",").map((cell) => cell.trim()),
    );
    const colCount = Math.max(...rows.map((r) => r.length), 1);

    // 规范化每行列数
    const normalized = rows.map((r) => {
      while (r.length < colCount) r.push("");
      return r;
    });

    const mdTable = [
      `| ${normalized[0].join(" | ")} |`,
      `| ${Array(colCount).fill("---").join(" | ")} |`,
      ...normalized.slice(1).map((r) => `| ${r.join(" | ")} |`),
    ].join("\n");

    parts.push(`### ${name}\n\n${mdTable}`);
  }

  return parts.join("\n\n");
}

async function parsePptx(
  buf: Buffer,
  startSlide?: number,
  endSlide?: number,
): Promise<string> {
  const unzipped = fflate.unzipSync(new Uint8Array(buf));
  // 过滤出幻灯片 XML 文件，按编号排序
  const slideFiles = Object.keys(unzipped)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.match(/slide(\d+)/i)?.[1] ?? "0", 10);
      const numB = parseInt(b.match(/slide(\d+)/i)?.[1] ?? "0", 10);
      return numA - numB;
    });

  if (slideFiles.length === 0) {
    return "PPT 文件中未找到幻灯片内容。";
  }

  const totalSlides = slideFiles.length;
  const start = Math.max(1, startSlide ?? 1);
  const end = Math.min(totalSlides, endSlide ?? totalSlides);
  if (start > end || start > totalSlides) {
    return `幻灯片范围无效：起始幻灯片 ${start} 超出总幻灯片数 ${totalSlides}。`;
  }

  const parts: string[] = [];
  for (let i = start - 1; i < end; i++) {
    const xml = new TextDecoder("utf-8").decode(unzipped[slideFiles[i]]);
    const texts = extractTextsFromPptxXml(xml);
    const slideNum = i + 1;
    parts.push(`## 幻灯片 ${slideNum}\n\n${texts || "（无文本内容）"}`);
  }

  return parts.join("\n\n");
}

/**
 * 从 PPTX 幻灯片 XML 中提取所有 `<a:t>` 文本节点。
 * 使用正则而非 XML 解析器，避免引入额外依赖。
 */
function extractTextsFromPptxXml(xml: string): string {
  // 匹配所有 <a:t ...>text</a:t> 或 <a:t>text</a:t>
  const re = /<a:t[^>]*>([^<]*)<\/a:t>/g;
  const texts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const text = match[1].trim();
    if (text) texts.push(text);
  }
  return texts.join("\n");
}

/**
 * pdfjs 文本提取不渲染，但 legacy build 的模块顶层代码会引用 DOMMatrix /
 * ImageData / Path2D（display/canvas.js 的 SCALE_MATRIX 等）。宿主（打包态
 * opencode sidecar 的旧 bun、纯 Node）没有这些全局时 import 即抛
 * ReferenceError。补占位即可——getTextContent 路径不会真正调用它们。
 * 必须在动态 import pdf.mjs 之前执行。
 */
function ensurePdfRuntimeGlobals(): void {
  for (const key of ["DOMMatrix", "ImageData", "Path2D"] as const) {
    if (!(key in globalThis)) Reflect.set(globalThis, key, class {});
  }
}

/**
 * pdfjs 在 Node.js 下强制走 fake worker：内部 `import(workerSrc)`，workerSrc
 * 默认 "./pdf.worker.mjs"，按 pdf.mjs 的模块 URL 相对解析。bun build 把
 * pdf.mjs 内联进单文件产物后，该相对路径指向 dist/mobilecoder-plugins/pdf.worker.mjs
 * （不存在），PDF 解析必失败——源码态直连 node_modules 所以单测发现不了。
 * 解法：把 worker 模块（随产物一起打包）挂到 globalThis.pdfjsWorker，
 * pdfjs 会优先取它的 WorkerMessageHandler，跳过按路径的动态 import。
 */
let pdfjsSetup: Promise<PdfjsModule> | undefined;

function ensurePdfjs(): Promise<PdfjsModule> {
  pdfjsSetup ??= (async () => {
    ensurePdfRuntimeGlobals();
    const [lib] = await Promise.all([
      import("pdfjs-dist/legacy/build/pdf.mjs"),
      import("pdfjs-dist/legacy/build/pdf.worker.min.mjs").then((mod) => {
        Reflect.set(globalThis, "pdfjsWorker", mod);
      }),
    ]);
    return lib;
  })();
  return pdfjsSetup;
}

async function parsePdf(
  buf: Buffer,
  filePath?: string,
  startPage?: number,
  endPage?: number,
): Promise<string> {
  let pdfjsOutput: string | undefined;
  let pdfjsError: unknown;
  let numPages = 0;

  // 1. 先尝试 pdfjs 纯 JS 解析
  try {
    const pdfjsLib = await ensurePdfjs();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buf),
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    numPages = pdf.numPages;

    const start = Math.max(1, startPage ?? 1);
    const end = Math.min(numPages, endPage ?? numPages);
    if (start > end || start > numPages) {
      return `页码范围无效：起始页 ${start} 超出文档总页数 ${numPages}。`;
    }

    const parts: string[] = [];
    for (let i = start; i <= end; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item) => {
          if ("str" in item) return item.str;
          return "";
        })
        .join(" ");
      if (pageText.trim()) {
        parts.push(`## 第 ${i} 页\n\n${pageText.trim()}`);
      }
    }

    pdfjsOutput = parts.length > 0
      ? parts.join("\n\n")
      : "PDF 文件中未提取到文本内容。";

    // 质量OK，直接返回
    if (isPdfTextQualityGood(pdfjsOutput)) {
      return pdfjsOutput;
    }
  } catch (error) {
    pdfjsError = error;
  }

  // 2. pdfjs 失败或质量差，且系统有 pdftotext，则 fallback
  if (filePath && await isPdftotextAvailable()) {
    try {
      return await parsePdfWithPdftotext(filePath, startPage, endPage);
    } catch (pdftotextError) {
      // fallback 也失败时，返回 pdfjs 的结果（如果有）或错误信息
      return pdfjsOutput ?? `PDF 解析失败：${pdfjsError instanceof Error ? pdfjsError.message : String(pdfjsError)}`;
    }
  }

  // 3. 没有 pdftotext 或 pdfjs 已有输出，直接返回
  return pdfjsOutput ?? `PDF 解析失败：${pdfjsError instanceof Error ? pdfjsError.message : String(pdfjsError)}`;
}

async function parseMarkdown(buf: Buffer): Promise<string> {
  return buf.toString("utf8");
}

// ── 旧版二进制 .ppt（PowerPoint 97-2003 OLE2）解析 ──
//
// 无维护中的纯 JS .ppt 解析库，这里用 cfb 读 OLE2 容器，自行遍历
// "PowerPoint Document" 流的 MS-PPT record 结构（POI HSLF 的等价路径）：
//
//   TextCharsAtom 0x0FBA → UTF-16LE 文本（中文 PPT 走此路径）
//   TextBytesAtom 0x0FA8 → 8-bit 文本（按 latin1 解码）
//   SlideListWithText 0x0FF0（Document 容器内）→ 按 SlidePersistAtom 0x03F3
//     分组，每组归属一张幻灯片（persist ID）的占位符文本（标题/正文）
//   Slide 容器 0x03EE（顶层）→ 容器内 TextAtom 为非占位符形状文本
//   PersistPtrIncrementalBlock 0x1772 → persist ID → Slide 容器流偏移（last-wins，
//     天然排除 fastsave 残留的死容器）；当前目录中的 Slide 按 pid 排序即幻灯片顺序

const PPT_RECORD = {
  textCharsAtom: 0x0fba,
  textBytesAtom: 0x0fa8,
  slidePersistAtom: 0x03f3,
  slideContainer: 0x03ee,
  slideListWithText: 0x0ff0,
  persistPtrIncrementalBlock: 0x1772,
  containerVersion: 0x0f,
} as const;

/** 幻灯片内部嵌入的剪贴板宿主标记（"___PPT10" 等），非用户可见文本。 */
const PPT_EMBED_MARK_RE = /^___PPT\d+$/;

async function parsePpt(
  buf: Buffer,
  startSlide?: number,
  endSlide?: number,
): Promise<string> {
  const cfbFile = cfb.read(buf);
  const entry = cfbFile.FileIndex.find((e) => e.name === "PowerPoint Document");
  if (!entry) return "PPT 文件中未找到幻灯片内容。";
  const raw = cfb.find(cfbFile, entry.name)?.content;
  if (!raw) return "PPT 文件中未找到幻灯片内容。";
  const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoderUtf16 = new TextDecoder("utf-16le");

  const readTextAtom = (off: number, len: number, type: number): string | null => {
    if (type === PPT_RECORD.textCharsAtom) return decoderUtf16.decode(data.subarray(off + 8, off + 8 + len));
    if (type === PPT_RECORD.textBytesAtom) return Buffer.from(data.subarray(off + 8, off + 8 + len)).toString("latin1");
    return null;
  };

  // persist ID → Slide 容器流偏移（同一 pid 多次出现时 last-wins）
  const persistDir = new Map<number, number>();
  // persist ID → 占位符文本（SLWT 分组，同 pid last-wins）
  const slwtTexts = new Map<number, string[]>();
  // Slide 容器流偏移 → 形状文本
  const slideShapeTexts = new Map<number, string[]>();

  const collectContainerTexts = (start: number, end: number, out: string[]): void => {
    let p = start;
    while (p + 8 <= end) {
      const verInstance = view.getUint16(p, true);
      const type = view.getUint16(p + 2, true);
      const len = view.getUint32(p + 4, true);
      if ((verInstance & 0x000f) === PPT_RECORD.containerVersion) {
        collectContainerTexts(p + 8, Math.min(p + 8 + len, end), out);
      } else {
        const text = readTextAtom(p, len, type);
        if (text !== null && !PPT_EMBED_MARK_RE.test(text)) out.push(text);
      }
      p += 8 + len;
    }
  };

  const walk = (start: number, end: number): void => {
    let p = start;
    while (p + 8 <= end) {
      const verInstance = view.getUint16(p, true);
      const type = view.getUint16(p + 2, true);
      const len = view.getUint32(p + 4, true);
      const ver = verInstance & 0x000f;
      const childEnd = Math.min(p + 8 + len, end);
      if (type === PPT_RECORD.persistPtrIncrementalBlock) {
        let q = p + 8;
        while (q + 4 <= childEnd) {
          const header = view.getUint32(q, true);
          const count = (header >>> 20) & 0xfff;
          const startPid = header & 0xfffff;
          q += 4;
          for (let i = 0; i < count && q + 4 <= childEnd; i++) {
            persistDir.set(startPid + i, view.getUint32(q, true));
            q += 4;
          }
        }
      } else if (ver === PPT_RECORD.containerVersion && type === PPT_RECORD.slideListWithText) {
        let q = p + 8;
        let currentPid: number | null = null;
        while (q + 8 <= childEnd) {
          const childType = view.getUint16(q + 2, true);
          const childLen = view.getUint32(q + 4, true);
          if (childType === PPT_RECORD.slidePersistAtom) {
            // SlidePersistAtom payload 首个 4 字节为 psidRef
            currentPid = view.getUint32(q + 8, true);
            slwtTexts.set(currentPid, []);
          } else if (currentPid !== null) {
            const text = readTextAtom(q, childLen, childType);
            if (text !== null) slwtTexts.get(currentPid)?.push(text);
          }
          q += 8 + childLen;
        }
      } else if (ver === PPT_RECORD.containerVersion && type === PPT_RECORD.slideContainer) {
        const texts: string[] = [];
        collectContainerTexts(p + 8, childEnd, texts);
        slideShapeTexts.set(p, texts);
      } else if (ver === PPT_RECORD.containerVersion) {
        walk(p + 8, childEnd);
      }
      p += 8 + len;
    }
  };

  walk(0, view.byteLength);

  // 反查：容器偏移 → persist ID；仅当前 persist 目录中的 Slide 容器有效
  const offsetToPid = new Map<number, number>();
  for (const [pid, offset] of persistDir) offsetToPid.set(offset, pid);

  const slides = [...slideShapeTexts.entries()]
    .filter(([offset]) => offsetToPid.has(offset))
    .map(([offset, shapeTexts]) => {
      const pid = offsetToPid.get(offset) ?? 0;
      return { pid, texts: [...(slwtTexts.get(pid) ?? []), ...shapeTexts] };
    })
    .sort((a, b) => a.pid - b.pid);

  if (slides.length === 0) return "PPT 文件中未找到幻灯片内容。";

  const totalSlides = slides.length;
  const start = Math.max(1, startSlide ?? 1);
  const end = Math.min(totalSlides, endSlide ?? totalSlides);
  if (start > end || start > totalSlides) {
    return `幻灯片范围无效：起始幻灯片 ${start} 超出总幻灯片数 ${totalSlides}。`;
  }

  const parts = slides.slice(start - 1, end).map((slide, i) => {
    const actualIndex = start - 1 + i;
    const text = slide.texts
      .map((t) => t.replace(/\r/g, "\n").trim())
      .filter(Boolean)
      .join("\n\n");
    return `## 幻灯片 ${actualIndex + 1}\n\n${text || "（无文本内容）"}`;
  });
  return parts.join("\n\n");
}

// ── 解析器路由 ──

type Parser = (buf: Buffer, ...args: string[]) => Promise<string>;

const PARSERS: Record<string, Parser> = {
  ".docx": parseDocx,
  ".doc": parseDoc,
  ".xlsx": parseExcel,
  ".xls": parseExcel,
  ".md": parseMarkdown,
};
// PDF/PPT/PPTX 在 execute 中直接调用，因为它们需要额外的分页参数和文件路径。

// ── 插件入口 ──

export const MobileWorkFileReader = async (input: PluginInput = {}) => ({
  /**
   * 附件路径自愈（执行前改写入参）。模型把消息标记里 CWD 相对的
   * `../.mobilework/inbox/<sid>/<file>` 丢掉 `../`、或按它自以为的 CWD 拼成绝对路径时，
   * read / read_document 会直接报 File not found（2026-09-14 实证：read 报错 → 模型改
   * 用 bash `find /` 自救，白跑一轮并留下一个报错工具卡）。这里是唯一能在工具执行前
   * 修好它的接缝：不改消息标记（标记本身对模型是正确的、也是预览链路取路径的来源），
   * 只在原路径不可读、且 inbox 位置真实存在该文件时改写，详见 resolveHealedInboxPath。
   */
  "tool.execute.before": async (hook: ToolExecuteBeforeHook, output: ToolExecuteBeforeOutput) => {
    const keys = FILE_PATH_ARG_KEYS[hook.tool];
    if (!keys || !output?.args) return;
    for (const key of keys) {
      const value = output.args[key];
      if (typeof value !== "string" || value.trim().length === 0) continue;
      const healed = resolveHealedInboxPath(value, [input.directory, input.worktree], hook.sessionID);
      if (healed !== null) {
        console.warn(`[mobilework] ${hook.tool} 附件路径自愈：${value} → ${healed}`);
        output.args[key] = healed;
      }
      return;
    }
  },
  tool: {
    read_document: {
      description:
        "将 Office/PDF 文件转换为 Markdown 文本，以便读取和分析其内容。" +
        "支持格式：.docx/.doc（Word 文档）、.xlsx/.xls（Excel 表格）、.pptx/.ppt（PowerPoint 幻灯片）、.pdf（PDF 文档）、.md（Markdown 文件）。" +
        "路径可以是相对当前会话目录（环境信息里的 Working directory）的相对路径，也可以直接写绝对路径；" +
        "文件位于工作区根目录而不在当前会话目录时，用 ../<文件名> 或直接传绝对路径，不要仅凭当前目录里没有就断定文件不存在。" +
        "当用户让你查看、读取、分析、处理这些文件内容时，务必先调用本工具将其转为 Markdown，不要用 read 工具直接读二进制文件。" +
        "对于 PDF/PPT 必须按页分批读取：每次只读取 3-5 页，如果返回结果被截断，则缩小到 1-2 页再次调用。" +
        "绝不要一次读取 10 页以上或一次性读取剩余全部页面。优先使用 start_page/end_page 精确控制范围。",
      args: readDocumentArgsSchema.shape,
      async execute(rawArgs: unknown, context: OpenCodeContext): Promise<string> {
        // 1. 解析参数
        const args = readDocumentArgsSchema.parse(rawArgs);
        const extension = extname(args.file_path).toLowerCase();

        if (!SUPPORTED_EXTENSIONS.includes(extension as typeof SUPPORTED_EXTENSIONS[number])) {
          return `不支持的文件格式 **${extension || "（无扩展名）"}**。\n\n支持的格式：${SUPPORTED_EXTENSIONS_HELP}`;
        }

        // 2. 解析文件路径
        // 附件（上传文件）按 inbox 锚点解析，其余路径仍走严格解析：
        // 时间目录会话的附件在 CWD 之外（消息标记即 `../.mobilework/inbox/<sid>/<file>`），
        // 严格版会把这条**正确**的路径判成越界，模型只能自己 `cp` 到工作目录绕路
        // （2026-09-14 实测）。但也不能改成通用「向祖先回溯」——那会把 `../anything` 也放行，
        // 放宽 read_document 的读取边界（越界路径仍应被拒绝）。
        let absPath: string;
        try {
          absPath = resolveInboxPath(args.file_path, [context.directory, context.worktree], context.sessionID)
            ?? resolveSourcePath(context.directory, context.worktree, args.file_path);
        } catch (error) {
          return `路径解析失败：${error instanceof Error ? error.message : String(error)}`;
        }

        // 3. 检查文件
        let fileInfo: Awaited<ReturnType<typeof stat>>;
        try {
          fileInfo = await stat(absPath);
        } catch {
          return `文件不存在：${args.file_path}`;
        }

        if (!fileInfo.isFile()) {
          return `路径不是文件：${args.file_path}`;
        }

        if (fileInfo.size > MAX_FILE_SIZE) {
          return `文件过大（${(fileInfo.size / 1024 / 1024).toFixed(1)}MB），超过 ${MAX_FILE_SIZE / 1024 / 1024}MB 上限。`;
        }

        // 4. 读取文件
        let buf: Buffer;
        try {
          buf = await readFile(absPath);
        } catch (error) {
          return `读取文件失败：${error instanceof Error ? error.message : String(error)}`;
        }

        // 5. 解析
        let output: string;
        try {
          if (extension === ".pdf") {
            output = await parsePdf(buf, absPath, args.start_page, args.end_page);
          } else if (extension === ".pptx") {
            output = await parsePptx(buf, args.start_page, args.end_page);
          } else if (extension === ".ppt") {
            output = await parsePpt(buf, args.start_page, args.end_page);
          } else {
            const parser = PARSERS[extension];
            const extraArgs: string[] = [];
            if (extension === ".xlsx" || extension === ".xls") {
              if (args.sheet_name) extraArgs.push(args.sheet_name);
            }
            output = await parser(buf, ...extraArgs);
          }
        } catch (error) {
          return `解析失败：${error instanceof Error ? error.message : String(error)}`;
        }

        // 6. 截断过长输出
        if (output.length > MAX_OUTPUT_SIZE) {
          const truncated = output.slice(0, MAX_OUTPUT_SIZE);
          return (
            `${truncated}\n\n---\n> ⚠️ 输出内容过长（${output.length} 字符），已截断至前 ${MAX_OUTPUT_SIZE} 字符。`
          );
        }

        return output;
      },
    },
  },
});
