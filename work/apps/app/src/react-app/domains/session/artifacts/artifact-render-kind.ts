import { classifyFilePreview, csvDelimiter, officeFamily } from "./file-preview";
import type { OpenTargetPreview } from "./open-target";

/**
 * 渲染注册表的 key（Phase 3a）——把「用哪个渲染器」这件事收敛成一个超集枚举,
 * 覆盖两套预览面板各自的渲染分支。工作台远端预览(A)先落地;后续 Panel B 的
 * 只读/可编辑渲染器也归入同一注册表(Phase 3b/3c)。
 *
 * 这是**渲染分类**(比 `OpenTargetPreview` 更细:office 拆 sheet/doc/slide/legacy、
 * 文本拆 csv/text),与 `open-target.ts` 的 `previewForPath`(交付物 preview 事实源)
 * 是两个层次;Phase 3 收尾时再打通二者。
 */
export type ArtifactRenderKind =
  | "webpage"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "sheet"
  | "doc"
  | "slide"
  | "office"
  | "html"
  | "csv"
  | "text"
  | "mindmap"
  | "unsupported";

/**
 * 由 URL(或路径)+ `asWebpage` 标志派生渲染 kind。沿用 `file-preview.ts` 的
 * `classifyFilePreview` / `officeFamily` / `csvDelimiter`,只是把散落在 FilePreviewView
 * 里的嵌套判断收敛成单一函数,便于注册表分发与单测。
 */
export function artifactRenderKind(url: string, options: { asWebpage?: boolean } = {}): ArtifactRenderKind {
  if (options.asWebpage) return "webpage";
  const kind = classifyFilePreview(url);
  switch (kind) {
    case "image":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    case "pdf":
      return "pdf";
    case "html":
      return "html";
    case "office": {
      const family = officeFamily(url);
      return family === "sheet" ? "sheet" : family === "doc" ? "doc" : family === "slide" ? "slide" : "office";
    }
    case "text":
      return csvDelimiter(url) ? "csv" : "text";
    case "mindmap":
      return "mindmap";
    default:
      return "unsupported";
  }
}

/**
 * 把 Panel B（产物 tab）的 `OpenTargetPreview` 翻成渲染注册表的 `ArtifactRenderKind`
 * （Phase 3c）。此处**不重新分类**——Panel B 仍沿用它自己预计算的 `target.preview`,
 * 这一步只是把枚举翻成「用哪个渲染器」,以便复用同一套共享渲染器（`renderArtifactContent`）。
 *
 * 注:`markdown` 与 `text` 都归 `text`（是否按 markdown 渲染改由渲染线索 `markdown`
 * 布尔位携带）;`browser` → `webpage`;`external`（外链/不可内嵌）→ `unsupported`。
 * 渲染分类的彻底统一（`previewForPath` ↔ `classifyFilePreview`）留待 Phase 3 收尾。
 */
export function renderKindForPreview(preview: OpenTargetPreview): ArtifactRenderKind {
  switch (preview) {
    case "markdown":
    case "text":
      return "text";
    case "html":
      return "html";
    case "sheet":
      return "sheet";
    case "slides":
      return "slide";
    case "document":
      return "doc";
    case "image":
      return "image";
    case "video":
      return "video";
    case "pdf":
      return "pdf";
    case "mindmap":
      return "mindmap";
    case "browser":
      return "webpage";
    case "external":
      return "unsupported";
  }
}
