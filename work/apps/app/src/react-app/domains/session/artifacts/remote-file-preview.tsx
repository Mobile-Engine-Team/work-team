/** @jsxImportSource react */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";

import type { OpenworkServerClient } from "@/app/lib/openwork-server";

import {
  csvDelimiter,
  isAbsoluteHttpUrl,
  isMarkdownPreview,
  officeViewerUrl,
  previewBlobMime,
  type FilePreviewTarget,
} from "./file-preview";
import {
  registerPreviewDirectory,
  revokePreviewDirectory,
} from "../../auth/mobilework-client";
import { needsAuthorizedAssetFetch } from "@/react-app/domains/shared/assets-api";
import { LibreofficePreviewGate } from "@/react-app/domains/desktop-component/desktop-component-download";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  parseSpreadsheet,
  type XlsxChart,
  type XlsxSheet,
  type XlsxWorkbook,
} from "./xlsx-model";
import { XlsxChartView } from "./xlsx-chart-view";
import { PptxBytesPreview } from "./office-preview";
import { MarkmapPreview } from "./mindmap-preview";
import {
  HTMLPreview,
  ImagePreview,
  MarkdownPreview,
  PdfPreview,
  PlainText,
  PreviewError,
  PreviewProgress,
  PreviewUnavailable,
} from "./preview";
import {
  artifactSourceKey,
  loadArtifactContent,
  type ArtifactSource,
  type DownloadProgress,
} from "./artifact-content";
import { artifactRenderKind, type ArtifactRenderKind } from "./artifact-render-kind";

/**
 * URL 交付物（result_file 产出，来自远端 HTTP 资源）
 * 的「取数 → 渲染」预览子系统。原内联于 `../panel/workbench-panel.tsx`，Phase 0 抽出
 * 为独立模块。Phase 1 起取数统一走 `./artifact-content` 的 `loadArtifactContent`。
 *
 * Phase 3b：渲染器拆成「载入器 + 纯展示视图」两层——载入器按 `ArtifactSource`
 * 取数（URL 直链或工作区文件皆可）并处理进度/错误,纯展示视图（`*Table` / `*Doc`）
 * 只接收**已加载内容**、不再自取数,从而脱离 URL 耦合,供 Panel B 的工作区来源在
 * 3c 复用同一套渲染。网页 / 旧 Office 在线预览器仍直连 URL；图片/视频/音频/PDF
 * 对需鉴权地址先取字节再 `blob:`（见 `AuthorizedBlobUrl`）。
 * 详见 `apps/app/pr/preview-panels-merge.md`。
 */

/** 按来源拉取文本内容（md/csv/json/html...），带下载进度（远端 URL 时）。 */
function useArtifactText(source: ArtifactSource) {
  const [progress, setProgress] = React.useState<DownloadProgress>({ loaded: 0, total: null });
  const query = useQuery<string>({
    queryKey: ["artifact-text", artifactSourceKey(source)] as const,
    queryFn: async () => (await loadArtifactContent(source, "text", setProgress)).data,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  return { ...query, progress };
}

/** 按来源拉取二进制内容（docx/pptx...），带下载进度（远端 URL 时）。 */
function useArtifactBinary(source: ArtifactSource) {
  const [progress, setProgress] = React.useState<DownloadProgress>({ loaded: 0, total: null });
  const query = useQuery<ArrayBuffer>({
    queryKey: ["artifact-binary", artifactSourceKey(source)] as const,
    queryFn: async () => (await loadArtifactContent(source, "binary", setProgress)).data,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  return { ...query, progress };
}

/**
 * 资产服务等需鉴权地址不能塞进 `<img>` / `<video>` / `<iframe src>`：
 * 子请求带不了 `Authorization`，网关 401 JSON 会变成裂图、播不了、或被当页面渲染。
 * 先经 `loadArtifactContent`（内部 `assets:fetch`）取字节，再交给原生标签一个 `blob:`。
 *
 * 公网直链 仍走原 URL，避免无 CORS 的对象存储被 fetch 卡死。
 */
function AuthorizedBlobUrl({
  url,
  mimeType,
  label,
  children,
}: {
  url: string;
  mimeType: string;
  label: string;
  children: (objectUrl: string) => React.ReactNode;
}) {
  const source: ArtifactSource = { kind: "url", url };
  const { data, error, isError, isLoading, progress } = useArtifactBinary(source);
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!data) {
      setObjectUrl(null);
      return;
    }
    const next = URL.createObjectURL(new Blob([data], { type: mimeType }));
    setObjectUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [data, mimeType]);

  if (isLoading) {
    return <PreviewProgress loaded={progress.loaded} total={progress.total} label={label} />;
  }
  if (isError || !objectUrl) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载文件预览"} />;
  }
  return <>{children(objectUrl)}</>;
}

function withAuthorizedMediaSrc(
  url: string,
  mimeType: string,
  label: string,
  render: (src: string) => React.ReactNode,
): React.ReactNode {
  if (!needsAuthorizedAssetFetch(url)) return render(url);
  return (
    <AuthorizedBlobUrl url={url} mimeType={mimeType} label={label}>
      {render}
    </AuthorizedBlobUrl>
  );
}

/** 微软在线预览器只能拉公网直链；鉴权 static-resource 交给它只会 401。 */
function publicOfficeFallbackUrl(url: string): string | undefined {
  return isAbsoluteHttpUrl(url) && !needsAuthorizedAssetFetch(url) ? url : undefined;
}

/** 解析 CSV/TSV：支持双引号包裹、转义引号（""）、字段内换行、CRLF。 */
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => !(entry.length === 1 && entry[0] === ""));
}

/** CSV/TSV 表格（已加载文本 → 渲染,首行表头,斑马纹,表头吸顶）。纯展示,不取数。 */
function CsvTable({ text, delimiter }: { text: string; delimiter: string }) {
  const rows = parseDelimited(text, delimiter);
  if (rows.length === 0) return <PreviewUnavailable />;

  const header = rows[0];
  const body = rows.slice(1);
  return (
    // 灰底内边距放在「不滚动」层；滚动层无 padding，避免 sticky 表头上方空隙透字。
    <div className="flex h-full min-h-0 flex-col bg-[var(--mw-gray-10)] p-4 duration-300 animate-in fade-in dark:bg-transparent">
      <div className="mw-preview-scroll mw-preview-sticky-scroll min-h-0 flex-1 overflow-auto">
        <table className="mw-preview-table w-max min-w-full mx-auto bg-white text-xs text-[var(--mw-gray-1)] shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:bg-[var(--mw-composer-shell)] dark:text-dls-text">
          <thead>
            <tr>
              {header.map((cell, index) => (
                <th
                  key={index}
                  className="mw-preview-table__head sticky top-0 z-20 border border-[var(--mw-gray-7)] bg-[var(--mw-gray-8)] px-2.5 py-1.5 text-left font-medium whitespace-nowrap dark:border-dls-border dark:bg-[var(--mw-composer-shell)]"
                >
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((entry, rowIndex) => (
              <tr
                key={rowIndex}
                className={
                  rowIndex % 2 === 1 ? "bg-[var(--mw-gray-9)] dark:bg-[var(--mw-composer-shell)]" : "bg-white dark:bg-[var(--mw-composer-shell)]"
                }
              >
                {entry.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    className="border border-[var(--mw-gray-7)] px-2.5 py-1.5 align-middle whitespace-nowrap dark:border-dls-border"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
/** CSV/TSV 载入器：按来源取文本 → CsvTable。 */
function CsvPreview({ source, delimiter }: { source: ArtifactSource; delimiter: string }) {
  const { data, error, isError, isLoading, progress } = useArtifactText(source);

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载表格…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载表格预览"} />;
  }
  return <CsvTable text={data} delimiter={delimiter} />;
}

/** 文档正文（已加载文本 → markdown 或纯文本渲染）。纯展示,不取数。 */
function TextDoc({ text, markdown, sourceUrl }: { text: string; markdown: boolean; sourceUrl?: string }) {
  return markdown ? (
    <MarkdownPreview content={text} sourceUrl={sourceUrl} className="duration-300 animate-in fade-in" />
  ) : (
    <PlainText content={text} className="duration-300 animate-in fade-in" />
  );
}
/** Markdown / 其它纯文本载入器：按来源取文本 → TextDoc。 */
function MarkdownOrTextPreview({
  source,
  markdown,
  sourceUrl,
}: {
  source: ArtifactSource;
  markdown: boolean;
  sourceUrl?: string;
}) {
  const { data, error, isError, isLoading, progress } = useArtifactText(source);

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载文档…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载文件预览"} />;
  }
  return <TextDoc text={data} markdown={markdown} sourceUrl={sourceUrl} />;
}

/** 远端脑图：取数（与 MarkdownOrTextPreview 同构）后交给 markmap 渲染。 */
function MarkmapOrTextPreview({ source }: { source: ArtifactSource }) {
  const { data, error, isError, isLoading, progress } = useArtifactText(source);
  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载脑图…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载文件预览"} />;
  }
  return <MarkmapPreview text={data} />;
}

/** 给抓取到的 HTML 注入 <base>，使其中的相对资源仍指向源目录。 */
export function injectBaseHref(html: string, baseHref: string): string {
  if (!baseHref || /<base\b/i.test(html)) return html;
  const tag = `<base href="${baseHref}">`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (match) => `${match}${tag}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (match) => `${match}<head>${tag}</head>`);
  return `${tag}${html}`;
}

/**
 * HTML 交付物（已加载源码 → srcDoc 内联渲染）。纯展示,不取数。用 srcDoc 内联绕开
 * 对象存储的 Content-Type / Content-Disposition 导致 `<iframe src>` 直接下载(表现
 * 为空白)的问题。`baseHref` 可选:有则注入 <base>,使相对资源仍指向源目录。
 */
function HtmlDoc({
  html,
  name,
  baseHref,
}: {
  html: string;
  name: string;
  baseHref?: string;
}) {
  const content = injectBaseHref(html, baseHref ?? "");
  return (
    <HTMLPreview
      // 预览 iframe 挂载后若再更新 srcDoc,这个沙箱帧会停在「布局不运行」的状态:
      // 子文档 innerWidth/innerHeight 正常,但 html/body 及所有元素的
      // getBoundingClientRect() 恒为 0×0,于是整个预览区一片空白。CDP 实测,
      // 重载后正常点开即可复现;把 iframe 换成新节点(而不是改属性)就正常。
      // 机制未定位——脱离本应用的合成复现(改属性/改属性时机/0 尺寸容器/沙箱变体)
      // 均未能复现,故这里按现象加固,不按推测的机制。
      key={baseHref ?? ""}
      type="text"
      title={name}
      content={content}
      className="duration-300 animate-in fade-in"
    />
  );
}

/** HTML 载入器：按来源取源码 → HtmlDoc。 */
function HtmlDocPreview({
  source,
  name,
  baseHref,
}: {
  source: ArtifactSource;
  name: string;
  baseHref?: string;
}) {
  const { data, error, isError, isLoading, progress } = useArtifactText(source);

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载页面…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载页面预览"} />;
  }
  return <HtmlDoc html={data} name={name} baseHref={baseHref} />;
}

/** Excel 宽度单位 → 列 min-width（px）。作下限，真实宽度由 nowrap 内容撑开。 */
function columnMinWidthPx(width: number | null): number {
  if (width == null || width <= 0) return 80;
  return Math.max(Math.round(width * 8 + 12), 64);
}

/** 0-based 列索引 → Excel 列标（A … Z, AA …）。 */
function columnIndexToLetter(index: number): string {
  let n = index;
  let label = "";
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

/** 安全求列数：禁止 `Math.max(...rowLengths)`（大表会栈溢出 / 卡死）。 */
function maxColumnCount(sheet: XlsxSheet): number {
  let max = sheet.columnWidths.length;
  for (const row of sheet.grid) {
    if (row.length > max) max = row.length;
  }
  return Math.max(max, 1);
}

const XLSX_ROW_ESTIMATE_PX = 28;
const XLSX_STUB_COL_PX = 48;
const XLSX_CELL_CLASS =
  "border border-[var(--mw-gray-7)] bg-white px-2 py-1 align-middle whitespace-nowrap dark:border-dls-border dark:bg-[var(--mw-composer-shell)]";
const XLSX_HEAD_CLASS =
  "mw-preview-table__head sticky top-0 z-20 border border-[var(--mw-gray-7)] bg-[var(--mw-gray-8)] px-2 py-1 text-center text-[11px] font-medium whitespace-nowrap text-[var(--mw-gray-3)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)]";
const XLSX_STUB_CLASS =
  "mw-preview-table__stub sticky left-0 z-10 border border-[var(--mw-gray-7)] bg-[var(--mw-gray-8)] px-1 py-1 text-center text-[11px] font-normal whitespace-nowrap text-[var(--mw-gray-3)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)]";

/**
 * xlsx 预览的两种视图：单元格表格 / sheet 内嵌图表。
 */
type XlsxSheetTab = "table" | "chart";

/**
 * xlsx 表格（已解析 `XlsxWorkbook` → 自绘 `<table>`）。
 * - 单元格不换行，列随内容撑开，滚动层提供横向/纵向滚动条。
 * - 行虚拟化：大表切 sheet 时只挂可见行 DOM，避免主线程卡死；数据不全量裁剪。
 * - 当前 sheet 有图表时，底栏右侧提供「表格 / 图表」切换；切 sheet 重置回表格。
 */
function XlsxTable({ sheets, charts }: { sheets: XlsxSheet[]; charts: XlsxChart[] }) {
  const [activeSheet, setActiveSheet] = React.useState(0);
  const [view, setView] = React.useState<XlsxSheetTab>("table");
  const [isPending, startTransition] = React.useTransition();
  const scrollRef = React.useRef<HTMLDivElement>(null);

  if (sheets.length === 0) return <PreviewUnavailable />;

  const index = Math.min(activeSheet, sheets.length - 1);
  const sheet = sheets[index];
  if (!sheet) return <PreviewUnavailable />;

  return (
    <XlsxSheetView
      key={index}
      sheet={sheet}
      sheets={sheets}
      activeIndex={index}
      charts={charts.filter((chart) => chart.sheetName === sheet.name)}
      view={view}
      isPending={isPending}
      scrollRef={scrollRef}
      onSelectSheet={(next) => {
        startTransition(() => {
          setActiveSheet(next);
          setView("table");
        });
      }}
      onSelectView={setView}
    />
  );
}

function XlsxSheetView({
  sheet,
  sheets,
  activeIndex,
  charts,
  view,
  isPending,
  scrollRef,
  onSelectSheet,
  onSelectView,
}: {
  sheet: XlsxSheet;
  sheets: XlsxSheet[];
  activeIndex: number;
  charts: XlsxChart[];
  view: XlsxSheetTab;
  isPending: boolean;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onSelectSheet: (index: number) => void;
  onSelectView: (view: XlsxSheetTab) => void;
}) {
  const columnCount = React.useMemo(() => maxColumnCount(sheet), [sheet]);

  const rowVirtualizer = useVirtualizer({
    count: sheet.grid.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => XLSX_ROW_ESTIMATE_PX,
    overscan: 16,
  });

  React.useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [activeIndex, scrollRef]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end
      : 0;
  const colSpanAll = columnCount + 1;
  const showChart = view === "chart" && charts.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--mw-gray-10)] duration-300 animate-in fade-in dark:bg-transparent">
      <div className="min-h-0 flex-1 overflow-hidden p-4">
        {showChart ? (
          <XlsxChartView charts={charts} />
        ) : (
          <div
            ref={scrollRef}
            className={cn(
              "mw-preview-scroll mw-preview-sticky-scroll h-full overflow-auto",
              isPending && "opacity-60",
            )}
          >
            <table className="mw-preview-table w-max min-w-full bg-white text-xs text-dls-text shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:bg-[var(--mw-composer-shell)]">
              <colgroup>
                <col style={{ width: XLSX_STUB_COL_PX, minWidth: XLSX_STUB_COL_PX }} />
                {Array.from({ length: columnCount }, (_, colIndex) => {
                  const minWidth = columnMinWidthPx(sheet.columnWidths[colIndex] ?? null);
                  return <col key={colIndex} style={{ minWidth }} />;
                })}
              </colgroup>
              <thead>
                <tr>
                  <th
                    className="mw-preview-table__head sticky top-0 left-0 z-30 border border-[var(--mw-gray-7)] bg-[var(--mw-gray-8)] px-1 py-1 text-center text-[11px] font-normal whitespace-nowrap text-[var(--mw-gray-3)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)]"
                    style={{ minWidth: XLSX_STUB_COL_PX }}
                  />
                  {Array.from({ length: columnCount }, (_, colIndex) => (
                    <th key={colIndex} className={XLSX_HEAD_CLASS}>
                      {columnIndexToLetter(colIndex)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paddingTop > 0 ? (
                  <tr aria-hidden>
                    <td
                      colSpan={colSpanAll}
                      style={{ height: paddingTop, padding: 0, border: "none" }}
                    />
                  </tr>
                ) : null}
                {virtualRows.map((virtualRow) => {
                  const row = sheet.grid[virtualRow.index] ?? [];
                  return (
                    <tr key={virtualRow.key} data-index={virtualRow.index}>
                      <th className={XLSX_STUB_CLASS}>{virtualRow.index + 1}</th>
                      {Array.from({ length: columnCount }, (_, colIndex) => {
                        const cell = row[colIndex];
                        if (cell === null) return null;
                        if (cell === undefined) {
                          return <td key={colIndex} className={XLSX_CELL_CLASS} />;
                        }
                        return (
                          <td
                            key={colIndex}
                            colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                            rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                            className={XLSX_CELL_CLASS}
                            style={{
                              fontWeight: cell.bold ? 600 : undefined,
                              fontStyle: cell.italic ? "italic" : undefined,
                              color: cell.color ?? undefined,
                              backgroundColor: cell.background ?? undefined,
                              textAlign: cell.align ?? undefined,
                            }}
                          >
                            {cell.text}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {paddingBottom > 0 ? (
                  <tr aria-hidden>
                    <td
                      colSpan={colSpanAll}
                      style={{ height: paddingBottom, padding: 0, border: "none" }}
                    />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <XlsxSheetTabs
        sheets={sheets}
        activeIndex={activeIndex}
        showViewToggle={charts.length > 0}
        view={view}
        onSelectSheet={onSelectSheet}
        onSelectView={onSelectView}
      />
    </div>
  );
}

/** 底栏：sheet 标签 + （有图表时）表格/图表切换。 */
function XlsxSheetTabs({
  sheets,
  activeIndex,
  showViewToggle,
  view,
  onSelectSheet,
  onSelectView,
}: {
  sheets: XlsxSheet[];
  activeIndex: number;
  showViewToggle: boolean;
  view: XlsxSheetTab;
  onSelectSheet: (index: number) => void;
  onSelectView: (view: XlsxSheetTab) => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-[var(--mw-gray-7)] bg-[var(--mw-gray-10)] px-2 py-1 dark:border-dls-border dark:bg-transparent">
      <div className="mw-preview-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {sheets.map((entry, entryIndex) => (
          <button
            key={entryIndex}
            type="button"
            onClick={() => onSelectSheet(entryIndex)}
            className={tabButtonClass(entryIndex === activeIndex)}
          >
            {entry.name}
          </button>
        ))}
      </div>
      {showViewToggle ? (
        <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-[var(--mw-gray-7)] p-0.5 dark:border-dls-border">
          <button
            type="button"
            aria-pressed={view === "table"}
            onClick={() => onSelectView("table")}
            className={tabButtonClass(view === "table", true)}
          >
            {t("preview.xlsx_table_view")}
          </button>
          <button
            type="button"
            aria-pressed={view === "chart"}
            onClick={() => onSelectView("chart")}
            className={tabButtonClass(view === "chart", true)}
          >
            {t("preview.xlsx_chart_view")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** sheet 标签与视图切换按钮共用样式，`compact` 给右侧分段控件。 */
function tabButtonClass(active: boolean, compact = false): string {
  const size = compact ? "rounded px-2.5 py-0.5" : "shrink-0 rounded-t px-3 py-1";
  const tone = active
    ? "bg-white text-[var(--mw-gray-1)] shadow-sm dark:bg-[var(--mw-composer-shell)] dark:text-dls-text"
    : "text-[var(--mw-gray-3)] hover:bg-white/70 hover:text-[var(--mw-gray-1)] dark:text-dls-secondary";
  return `${size} text-xs transition-colors ${tone}`;
}

/**
 * xlsx/xlsm 表格载入器：按来源取二进制 → ExcelJS 解析（懒加载,缓存进 query）→
 * XlsxTable。替代微软在线预览器。
 */
function XlsxPreview({ source }: { source: ArtifactSource }) {
  const [progress, setProgress] = React.useState<DownloadProgress>({ loaded: 0, total: null });
  const { data, error, isError, isLoading } = useQuery<XlsxWorkbook>({
    queryKey: ["artifact-xlsx", artifactSourceKey(source)] as const,
    queryFn: async () => {
      const { data: buffer } = await loadArtifactContent(source, "binary", setProgress);
      return parseSpreadsheet(buffer);
    },
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载表格…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载表格预览"} />;
  }
  return <XlsxTable sheets={data.sheets} charts={data.charts} />;
}

/**
 * docx 文档（已加载 ArrayBuffer → docx-preview `renderAsync` 渲染进容器）。纯展示,
 * 不取数。保留样式/表格/图片/编号。仅支持 .docx/.docm。
 *
 * 本地 docx-preview 比 Word/微软在线预览器更严格：它对 OOXML 各部件逐一做严格 XML
 * 解析,任一可选部件非良构即抛错、整篇无法渲染。后端（如招投标生成服务）常把 AIGC
 * 水印写进 docProps/custom.xml 且写成非良构 XML（`< name="AIGC">…</>`），Word 能容忍、
 * docx-preview 不能。故本地渲染失败时:有 `fallbackUrl`（远端公网直链）则回退微软在线
 * 预览器（对可选损坏部件更宽容;需源 URL 公网可达）,否则（如工作区文件无公网直链）报错。
 */
function DocxDoc({ data, fallbackUrl }: { data: ArrayBuffer; fallbackUrl?: string }) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    setRenderError(null);
    container.replaceChildren();
    import("docx-preview")
      // ignoreWidth: 不写死页面的物理宽度（A4/Letter），改由 .mw-docx-host CSS 让每页
      // 随工作台容器宽度自适应（容器可被用户拖宽/拖窄），避免固定宽度溢出。
      .then(({ renderAsync }) =>
        renderAsync(data, container, undefined, { className: "docx", inWrapper: true, ignoreWidth: true }),
      )
      .catch((err: unknown) => {
        if (!cancelled) setRenderError(err instanceof Error ? err.message : "无法渲染文档");
      });
    return () => {
      cancelled = true;
    };
  }, [data]);

  const publicFallbackUrl = fallbackUrl && isAbsoluteHttpUrl(fallbackUrl) ? fallbackUrl : undefined;
  if (renderError) {
    return publicFallbackUrl ? (
      <iframe src={officeViewerUrl(publicFallbackUrl)} title={publicFallbackUrl} className="h-full w-full border-0" />
    ) : (
      <PreviewError message={renderError} />
    );
  }
  return (
    // 灰底画布 + 细滚动条；左右 padding，正文白卡居中（不改变 docx-preview 渲染逻辑）。
    <div className="mw-preview-scroll h-full overflow-auto bg-[var(--mw-gray-10)] px-6 py-4 duration-300 animate-in fade-in dark:bg-transparent">
      <div
        ref={containerRef}
        className="mw-docx-host mx-auto w-full max-w-[816px] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:bg-[var(--mw-composer-inner)]"
      />
    </div>
  );
}

/** docx 载入器：按来源取二进制 → DocxDoc。 */
function DocxPreview({ source, fallbackUrl }: { source: ArtifactSource; fallbackUrl?: string }) {
  const { data, error, isError, isLoading, progress } = useArtifactBinary(source);

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载文档…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载文档预览"} />;
  }
  return <DocxDoc data={data} fallbackUrl={fallbackUrl} />;
}

/**
 * pptx 幻灯片（已加载 ArrayBuffer → pptx-preview 渲染,内含 echarts 渲染图表）。纯展示,
 * 不取数。保真度有限,渲染失败时:有 `fallbackUrl` 则回退微软在线预览器,否则报错。
 * 仅支持 .pptx/.pptm。
 */
function PptxDoc({ data, fallbackUrl }: { data: ArrayBuffer; fallbackUrl?: string }) {
  const [failed, setFailed] = React.useState(false);
  const handleError = React.useCallback(() => setFailed(true), []);

  const publicFallbackUrl = fallbackUrl && isAbsoluteHttpUrl(fallbackUrl) ? fallbackUrl : undefined;
  if (failed) {
    return publicFallbackUrl ? (
      <iframe src={officeViewerUrl(publicFallbackUrl)} title={publicFallbackUrl} className="h-full w-full border-0" />
    ) : (
      <PreviewError message="无法渲染幻灯片" />
    );
  }
  return (
    <div className="mw-preview-scroll h-full overflow-auto bg-[var(--mw-gray-10)] px-6 py-4 duration-300 animate-in fade-in dark:bg-transparent">
      <PptxBytesPreview data={data} onError={handleError} className="w-full" />
    </div>
  );
}

/** pptx 载入器：按来源取二进制 → PptxDoc。 */
function PptxPreview({ source, fallbackUrl }: { source: ArtifactSource; fallbackUrl?: string }) {
  const { data, error, isError, isLoading, progress } = useArtifactBinary(source);

  if (isLoading) return <PreviewProgress loaded={progress.loaded} total={progress.total} label="正在加载幻灯片…" />;
  if (isError || data === undefined) {
    return <PreviewError message={error instanceof Error ? error.message : "无法加载幻灯片预览"} />;
  }
  return <PptxDoc data={data} fallbackUrl={fallbackUrl} />;
}

/**
 * 工作区 HTML（已加载源码）→ 自行解析 `<base href>` 后内联渲染。
 *
 * 需要独立成组件是因为 renderArtifactContent 是普通函数、不能调 hook。
 * `hints.baseHref` 若已显式给出则优先（URL 源那条路径自己算得出 base），
 * 否则按工作区来源向服务端 + 桌面协议解析。
 */
function WorkspaceHtmlDoc({
  html,
  name,
  baseHref,
  workspaceSource,
}: {
  html: string;
  name: string;
  baseHref?: string;
  workspaceSource?: WorkspaceFileSource;
}) {
  const resolved = useWorkspacePreviewUrl(baseHref ? undefined : workspaceSource);
  // 解析完成前不挂 iframe。srcDoc 那条路挂载后再改会让沙箱帧不再布局、预览区全白
  // (见 HtmlDoc 的 key 注释)；src 那条路则是避免先加载一遍无效地址再跳。
  if (resolved.pending) return <PreviewProgress mode="processing" label="正在准备预览…" />;

  // 拿到预览 server 的 baseUrl 就直接 src 加载：预览页由此获得真实 origin，
  // localStorage / 同源 fetch / cssRules / History 全部可用，也不再需要注入 <base>。
  const fileUrl = resolved.baseUrl && workspaceSource?.path
    ? `${resolved.baseUrl}${encodeURIComponent(basename(workspaceSource.path))}`
    : null;
  if (fileUrl && workspaceSource) {
    return (
      <HTMLPreview type="workspace" title={name} url={fileUrl} className="duration-300 animate-in fade-in" />
    );
  }

  // 非桌面端 / 登记失败：退化为 srcDoc 内联，相对资源不可用（与本方案落地前一致）。
  return <HtmlDoc html={html} name={name} baseHref={baseHref} />;
}

/** 工作区相对路径 → 文件名。预览 server 的 baseUrl 指向文件所在目录。 */
function basename(workspacePath: string): string {
  const segments = workspacePath.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? "";
}

/** 工作区文件来源，供 Office 转换和 HTML 相对资源解析使用。 */
export interface WorkspaceFileSource {
  client: OpenworkServerClient;
  workspaceId: string;
  localWorkspaceId?: string;
  path: string;
  sessionId?: string;
  updating?: boolean;
}

/**
 * 工作区 HTML 文件的预览 base URL：把「文件所在目录」换成本机 loopback 预览 server
 * 的地址（`http://127.0.0.1:<每预览独立端口>/<handle>/`），iframe 直接 `src` 加载。
 *
 * 为什么不是 `/files/raw`：那条要 Bearer header，而 iframe 的子资源请求带不了。
 * 为什么不再用 srcDoc + 自定义协议：srcDoc 文档是 opaque origin，`localStorage`
 * 直接抛 SecurityError —— AI 生成的页面一碰就整段脚本中断。走独立 origin 的 HTTP 后
 * 预览页拿到真实 origin，storage / 同源 fetch / cssRules / History 全部恢复。
 * 详见 docs/designs/html-preview-http-server.md。
 *
 * 目录由服务端解析：默认工作空间的会话文件在 per-session 子目录里，渲染层只有
 * sessionId、算不出 dirId（见服务端 files/preview-base）。
 *
 * 非桌面端解析不出 baseUrl —— 调用方退化为 srcDoc 内联，不报错。
 *
 * 三态而非「string | undefined」：调用方必须能区分「还在解析」和「解析完但没有
 * baseUrl」，解析期间要压住渲染，不能先挂一个指向空地址的 iframe 再改。
 */
type WorkspacePreviewUrl = { pending: true } | { pending: false; baseUrl?: string };

/** 解析请求的身份：同一个文件才复用上一次的结果，换文件立刻退回 pending。 */
function workspaceBaseKey(source: WorkspaceFileSource | undefined): string {
  const { client, workspaceId, localWorkspaceId, path, sessionId } = source ?? {};
  return client && workspaceId && path ? `${localWorkspaceId ?? workspaceId}\u0000${path}\u0000${sessionId ?? ""}` : "";
}

function useWorkspacePreviewUrl(source: WorkspaceFileSource | undefined): WorkspacePreviewUrl {
  const { client, workspaceId, path, sessionId } = source ?? {};
  const key = workspaceBaseKey(source);
  const [resolved, setResolved] = React.useState<{ key: string; base: WorkspacePreviewUrl } | null>(null);

  React.useEffect(() => {
    if (!client || !workspaceId || !path) return;
    let cancelled = false;
    let issuedHandle = "";

    void (async () => {
      // 每条退出路径都必须落到 pending: false，否则预览永远停在进度条上。
      let base: WorkspacePreviewUrl = { pending: false };
      try {
        const preview = await client.resolveWorkspaceFilePreviewBase(workspaceId, path, sessionId);
        const directory = preview?.directory?.trim();
        const registered = directory ? await registerPreviewDirectory(directory) : null;
        if (registered) {
          if (cancelled) {
            // 组件已卸载/切换：立刻还回去，别把目录读权限留到进程退出。
            void revokePreviewDirectory(registered.handle);
            return;
          }
          issuedHandle = registered.handle;
          base = { pending: false, baseUrl: registered.resourceBaseUrl };
        }
      } catch {
        // 解析或登记失败只影响相对资源，正文仍照常渲染（base 留空）。
      }
      if (!cancelled) setResolved({ key, base });
    })();

    return () => {
      cancelled = true;
      if (issuedHandle) void revokePreviewDirectory(issuedHandle);
    };
  }, [client, workspaceId, path, sessionId, key]);

  if (!key) return { pending: false };
  // 渲染期比对 key，而不是靠 effect 里 setState 回 pending —— 后者会漏出一帧
  // 「新文件 + 旧 base」的 srcDoc，正好触发我们要避免的那次挂载后修改。
  return resolved?.key === key ? resolved.base : { pending: true };
}

/** 转换超过该秒数后在进度文案后追加「首次转换可能较慢」提示。 */
const OFFICE_CONVERT_SLOW_HINT_SECONDS = 30;

/**
 * 粗估 PDF 页数，用于把 iframe 拉高到「整本可见」、让滚动落在外层细条上。
 * PDFium 的内建滚动条无法被父页 CSS 定制；页数估偏大只会多一点空白，估偏小会退回内建条。
 */
function estimatePdfPageCount(data: ArrayBuffer): number {
  const slice = data.byteLength > 2_000_000 ? data.slice(0, 2_000_000) : data;
  const sample = new TextDecoder("latin1").decode(slice);
  const countMatch = sample.match(/\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/);
  if (countMatch) {
    const n = Number(countMatch[1]);
    if (Number.isFinite(n) && n > 0 && n < 500) return n;
  }
  const pages = sample.match(/\/Type\s*\/Page\b/g)?.length ?? 1;
  return Math.min(Math.max(pages, 1), 200);
}

/**
 * 工作区 Office 预览：服务端 soffice 转 PDF，转换期间显示进度。
 * 失败（含 501 converter_unavailable）时渲染调用方的 fallback：DOC 提示下载或
 * 系统应用打开，幻灯片保留 pptx-preview。原文件不被转换结果覆盖。
 *
 * 画布对齐 Word/表格：灰底 + 左右 padding + `.mw-preview-scroll` 细滚动条。
 */
function WorkspaceOfficePdfPreview({
  source,
  title,
  format,
  fallback,
}: {
  source: WorkspaceFileSource;
  title: string;
  format: "document" | "slides";
  fallback: React.ReactNode;
}) {
  const { data, isError, isLoading } = useQuery<ArrayBuffer>({
    queryKey: ["workspace-office-pdf", source.localWorkspaceId ?? source.workspaceId, source.sessionId ?? "", source.path] as const,
    enabled: !source.updating,
    queryFn: async ({ signal }) => {
      const result = await source.client.convertWorkspaceFileToPdf(source.workspaceId, source.path, source.sessionId);
      signal.throwIfAborted();
      return result.data;
    },
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    retry: false,
  });

  const [pdfObjectUrl, setPdfObjectUrl] = React.useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);
  const shellRef = React.useRef<HTMLDivElement>(null);
  const [frameHeight, setFrameHeight] = React.useState<number | null>(null);

  React.useEffect(() => {
    if (!data) {
      setPdfObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
    setPdfObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [data]);

  // 转换是服务端的同步阻塞请求、没有真实进度可报，只显示已耗时。1s 的 UI
  // ticker 不是重试/等待循环，不属于 backoff.ts 头注释约束的 runWithBudget 场景。
  React.useEffect(() => {
    if (!isLoading) return;
    setElapsedSeconds(0);
    const startedAt = Date.now();
    const timer = setInterval(() => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [isLoading]);

  // 按页数把 iframe 拉高到整本高度，避免 PDFium 内建滚动条；外层 `.mw-preview-scroll` 负责滚动。
  React.useLayoutEffect(() => {
    // 文档用 PDF 查看器自身的连续页布局，不能套用幻灯片的 16:9 页高。
    if (format === "document" || !data || !pdfObjectUrl) {
      setFrameHeight(null);
      return;
    }
    const el = shellRef.current;
    if (!el) return;
    const pages = estimatePdfPageCount(data);
    const update = () => {
      const width = Math.max(el.clientWidth, 1);
      // 幻灯片多为 16:9；略加页间空隙，宁可偏高也不要矮到触发内建条。
      const pageHeight = Math.round(width * (9 / 16)) + 12;
      setFrameHeight(Math.max(el.clientHeight, pages * pageHeight));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data, pdfObjectUrl, format]);

  // 成功响应到 object URL 建立之间仍显示进度，不短暂落入失败回退。
  if (isLoading || (!isError && !pdfObjectUrl)) {
    const base = t(format === "document" ? "preview.converting_document_elapsed" : "preview.converting_slides_elapsed", {
      seconds: String(elapsedSeconds),
    });
    const label =
      elapsedSeconds >= OFFICE_CONVERT_SLOW_HINT_SECONDS
        ? `${base} · ${t("preview.converting_slides_slow_hint")}`
        : base;
    return <PreviewProgress mode="processing" label={label} />;
  }
  if (isError || !pdfObjectUrl) return <>{fallback}</>;
  // 灰底 + 左右留白；隐藏 PDFium 工具栏，幻灯片滚动走外层，文档保留查看器连续阅读。
  return (
    <div
      ref={shellRef}
      className="mw-preview-scroll h-full overflow-auto bg-[var(--mw-gray-10)] px-6 py-4 duration-300 animate-in fade-in dark:bg-transparent"
    >
      <iframe
        src={`${pdfObjectUrl}#toolbar=0&view=FitH`}
        title={title}
        className="mx-auto block w-full border-0 bg-white dark:bg-[var(--mw-composer-inner)]"
        style={{ height: frameHeight ?? "100%", minHeight: "100%" }}
      />
    </div>
  );
}

/**
 * 二进制 xlsx → 解析(懒加载,parseSpreadsheet 为异步)→ XlsxTable。用于 content-driven
 * 场景(内容已加载、无 useQuery 取数,如 Panel B)。远端 URL 场景请用带取数的 XlsxPreview。
 */
function XlsxBufferView({ data }: { data: ArrayBuffer }) {
  const [workbook, setWorkbook] = React.useState<XlsxWorkbook | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    setWorkbook(null);
    setFailed(false);
    parseSpreadsheet(data)
      .then((result) => {
        if (!cancelled) setWorkbook(result);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [data]);

  if (failed) return <PreviewError message="无法加载表格预览" />;
  if (!workbook) return <PreviewProgress mode="processing" label="正在加载表格…" />;
  return <XlsxTable sheets={workbook.sheets} charts={workbook.charts} />;
}

/** 已加载内容(content-driven 渲染用,不含取数):文本 or 二进制。 */
export type LoadedArtifactContent = { kind: "text"; text: string } | { kind: "binary"; data: ArrayBuffer };

/**
 * 渲染线索:与「内容来自哪里」无关的展示参数。`mediaUrl` 供原生标签(图片/视频/音频/
 * PDF/网页/旧 Office 在线预览器)用——远端交付物给公网直链,工作区文件给 blob objectUrl;
 * 其余(markdown 判定、相对链接根 sourceUrl、HTML baseHref、office 回退 fallbackUrl、
 * csv 分隔符)按来源可得性下传,缺省即降级(如工作区文件无公网直链时 docx/pptx 失败报错)。
 */
export interface ArtifactRenderHints {
  name: string;
  mediaUrl?: string | null;
  markdown?: boolean;
  sourceUrl?: string;
  baseHref?: string;
  fallbackUrl?: string;
  delimiter?: string;
  /**
   * 工作区文件来源：DOC/slide 渲染走服务端 soffice→PDF（slide 可回退前端渲染）；
   * html 渲染据此解析 `<base href>`，让相对资源（css/js/图片）可加载。
   */
  workspaceSource?: WorkspaceFileSource;
}

/**
 * 共享渲染注册表(Phase 3c):kind + 已加载内容 + 展示线索 → 渲染器。与 `renderRemoteArtifact`
 * (A 的按 URL 取数版)对称,但**不取数**——内容由调用方备好(工作台按 URL 取、Panel B
 * 按工作区文件取),两面板据此复用同一套纯展示视图。`switch` 对 `ArtifactRenderKind` 穷举。
 *
 * 注:目前 Panel B 经此收敛只读渲染;工作台(A)仍走各自的取数载入器(内部亦调用同一批纯
 * 视图),两条派发在 Phase 4 收敛为一。
 */
export function renderArtifactContent(
  kind: ArtifactRenderKind,
  content: LoadedArtifactContent | null,
  hints: ArtifactRenderHints,
): React.ReactNode {
  const { name, mediaUrl } = hints;
  const text = content?.kind === "text" ? content.text : null;
  const binary = content?.kind === "binary" ? content.data : null;
  switch (kind) {
    case "webpage":
      return mediaUrl ? (
        <iframe
          src={mediaUrl}
          title={name}
          className="h-full w-full border-0 bg-white"
          sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
        />
      ) : (
        <PreviewUnavailable />
      );
    case "image":
      return mediaUrl ? <ImagePreview src={mediaUrl} alt={name} /> : <PreviewUnavailable />;
    case "video":
      return mediaUrl ? (
        <div className="flex h-full items-center justify-center bg-black p-2">
          <video src={mediaUrl} controls className="max-h-full max-w-full" />
        </div>
      ) : (
        <PreviewUnavailable />
      );
    case "audio":
      return mediaUrl ? (
        <div className="flex h-full items-center justify-center p-4">
          <audio src={mediaUrl} controls className="w-full max-w-md" />
        </div>
      ) : (
        <PreviewUnavailable />
      );
    case "pdf":
      return mediaUrl ? <PdfPreview title={name} url={mediaUrl} /> : <PreviewUnavailable />;
    case "office":
      return mediaUrl && needsAuthorizedAssetFetch(mediaUrl) ? (
        <PreviewUnavailable />
      ) : mediaUrl ? (
        <iframe src={officeViewerUrl(mediaUrl)} title={name} className="h-full w-full border-0" />
      ) : (
        <PreviewUnavailable />
      );
    case "sheet":
      return binary ? <XlsxBufferView data={binary} /> : <PreviewUnavailable />;
    case "doc": {
      // Office 文档预览依赖 LibreOffice 组件（需求 4.1）：组件缺失/版本过低时，
      // 预览工作台先显示下载/更新进度，装好后自动继续渲染（门控内部幂等触发下发）。
      const docContent = hints.workspaceSource && /\.doc$/i.test(hints.workspaceSource.path) ? (
        <WorkspaceOfficePdfPreview
          key={artifactSourceKey({ kind: "workspace", ...hints.workspaceSource })}
          source={hints.workspaceSource}
          title={name}
          format="document"
          fallback={<PreviewError message={t("preview.document_conversion_failed")} />}
        />
      ) : binary ? (
        <DocxDoc data={binary} fallbackUrl={hints.fallbackUrl} />
      ) : (
        <PreviewUnavailable />
      );
      return <LibreofficePreviewGate>{docContent}</LibreofficePreviewGate>;
    }
    case "slide": {
      const fallback = binary ? <PptxDoc data={binary} fallbackUrl={hints.fallbackUrl} /> : <PreviewUnavailable />;
      const slideContent = hints.workspaceSource ? (
        <WorkspaceOfficePdfPreview
          key={artifactSourceKey({ kind: "workspace", ...hints.workspaceSource })}
          source={hints.workspaceSource}
          title={name}
          format="slides"
          fallback={fallback}
        />
      ) : (
        fallback
      );
      return <LibreofficePreviewGate>{slideContent}</LibreofficePreviewGate>;
    }
    case "html":
      return text !== null ? (
        <WorkspaceHtmlDoc
          html={text}
          name={name}
          baseHref={hints.baseHref}
          workspaceSource={hints.workspaceSource}
        />
      ) : mediaUrl ? (
        // 没有已加载文本时：仍走 HtmlDocPreview 取文本 + srcDoc。
        <HtmlDocPreview
          source={{ kind: "url", url: mediaUrl }}
          name={name}
          baseHref={mediaUrl.slice(0, mediaUrl.lastIndexOf("/") + 1)}
        />
      ) : (
        <PreviewUnavailable />
      );
    case "csv":
      return text !== null ? <CsvTable text={text} delimiter={hints.delimiter ?? ","} /> : <PreviewUnavailable />;
    case "text":
      return text !== null ? (
        <TextDoc text={text} markdown={hints.markdown ?? false} sourceUrl={hints.sourceUrl} />
      ) : (
        <PreviewUnavailable />
      );
    case "mindmap":
      return text !== null ? <MarkmapPreview text={text} /> : <PreviewUnavailable />;
    case "unsupported":
      return <PreviewUnavailable />;
  }
}

/**
 * 远端交付物渲染注册表（Phase 3a）:kind → 渲染器。取代原先 FilePreviewView 里的
 * 嵌套三元。`switch` 对 `ArtifactRenderKind` 穷举,新增/漏配某 kind 时 tsc 会报错。
 *
 * Phase 3b：内容类渲染器（sheet/doc/slide/html/csv/text）改为接收 `ArtifactSource`,
 * 此处以远端直链 `{ kind: "url", url }` 构造来源,并把与公网 URL 绑定的展示线索
 * （office 回退直链 `fallbackUrl`、HTML 的 `baseHref`、markdown 判定/相对链接根
 * `sourceUrl`）单独下传。图片/视频/音频/PDF 需鉴权时走 blob，不再直连 URL。
 */
function renderRemoteArtifact(
  kind: ArtifactRenderKind,
  target: FilePreviewTarget,
): React.ReactNode {
  const { url, name } = target;
  const source: ArtifactSource = { kind: "url", url };
  switch (kind) {
    case "webpage":
      return (
        <iframe
          src={url}
          title={name}
          className="h-full w-full border-0 bg-white"
          sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
        />
      );
    case "image":
      return withAuthorizedMediaSrc(url, previewBlobMime("image", name, url), "正在加载图片…", (src) => (
        <div className="flex h-full items-center justify-center overflow-auto p-3">
          <img src={src} alt={name} className="max-h-full max-w-full object-contain" />
        </div>
      ));
    case "video":
      return withAuthorizedMediaSrc(url, previewBlobMime("video", name, url), "正在加载视频…", (src) => (
        <div className="flex h-full items-center justify-center bg-black p-2">
          <video src={src} controls className="max-h-full max-w-full" />
        </div>
      ));
    case "audio":
      return withAuthorizedMediaSrc(url, previewBlobMime("audio", name, url), "正在加载音频…", (src) => (
        <div className="flex h-full items-center justify-center p-4">
          <audio src={src} controls className="w-full max-w-md" />
        </div>
      ));
    case "pdf":
      return withAuthorizedMediaSrc(url, previewBlobMime("pdf", name, url), "正在加载文档…", (src) => (
        <PdfPreview title={name} url={src} />
      ));
    case "sheet":
      return <XlsxPreview source={source} />;
    case "doc":
      return <DocxPreview source={source} fallbackUrl={publicOfficeFallbackUrl(url)} />;
    case "slide":
      // URL 源只可能是远端 HTTP 资源(resultFilePreviewUrl 不会产出 server
      // /files/raw URL),字节不经我方服务、无法转换,维持 pptx-preview;工作区文件经
      // Panel B 的 workspaceSource 走「soffice→PDF 优先」。
      return <PptxPreview source={source} fallbackUrl={publicOfficeFallbackUrl(url)} />;
    case "office":
      return needsAuthorizedAssetFetch(url) ? (
        <PreviewUnavailable />
      ) : (
        <iframe src={officeViewerUrl(url)} title={name} className="h-full w-full border-0" />
      );
    case "html":
      // 统一走取文本 + srcDoc；相对资源靠 <base>。
      return (
        <HtmlDocPreview
          source={source}
          name={name}
          baseHref={url.slice(0, url.lastIndexOf("/") + 1)}
        />
      );
    case "csv":
      return <CsvPreview source={source} delimiter={csvDelimiter(url) ?? ","} />;
    case "text":
      // URL 直链可能无扩展名（如对象存储签名地址），此时按展示名兜底判 markdown，
      // 避免 .md 交付物被当成纯文本原样展示。
      return <MarkdownOrTextPreview source={source} markdown={isMarkdownPreview(url) || isMarkdownPreview(name)} sourceUrl={url} />;
    case "mindmap":
      return <MarkmapOrTextPreview source={source} />;
    case "unsupported":
      return <PreviewUnavailable />;
  }
}

/**
 * 直接预览一个远端交付物 URL（result_file 产出，托管在对象存储上）。按扩展名派生
 * `ArtifactRenderKind`,再经注册表分发渲染。
 */
export function FilePreviewView({
  target,
}: {
  target: FilePreviewTarget;
}) {
  // 远端下载 URL 可能无扩展名；URL 无法分类时使用展示名。
  const kindFromUrl = artifactRenderKind(target.url, { asWebpage: target.asWebpage });
  const kind =
    kindFromUrl !== "unsupported"
      ? kindFromUrl
      : artifactRenderKind(target.name, { asWebpage: target.asWebpage });
  // 文件名 + 标题旁打开图标已合并到 WorkbenchPanel「文件」chrome；
  // 灰底圆角画布由 WorkbenchPanel 包裹，此处只渲染内容。
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        {renderRemoteArtifact(kind, target)}
      </div>
    </div>
  );
}
