import { describe, expect, it } from "bun:test";

import {
  artifactRenderKind,
  type ArtifactRenderKind,
  renderKindForPreview,
} from "../src/react-app/domains/session/artifacts/artifact-render-kind";
import type { OpenTargetPreview } from "../src/react-app/domains/session/artifacts/open-target";

/**
 * 渲染注册表 key 的派生(Phase 3a)。锁定 URL/路径 → ArtifactRenderKind 的映射,
 * 与原 FilePreviewView 的嵌套判断等价:office 拆 sheet/doc/slide/legacy、文本拆
 * csv/text、asWebpage 覆盖一切。
 */
const CASES: Array<[string, ArtifactRenderKind]> = [
  ["https://cos/x/pic.png", "image"],
  ["a/b/photo.jpeg", "image"],
  ["clip.mp4", "video"],
  ["song.mp3", "audio"],
  ["doc.pdf", "pdf"],
  ["book.xlsx", "sheet"],
  ["sheet.xlsm", "sheet"],
  ["paper.docx", "doc"],
  ["deck.pptx", "slide"],
  ["legacy.doc", "office"],
  ["legacy.ppt", "office"],
  ["old.xls", "office"],
  ["page.html", "html"],
  ["data.csv", "csv"],
  ["table.tsv", "csv"],
  ["notes.md", "text"],
  ["readme.txt", "text"],
  ["data.json", "text"],
  // A 侧 classifyFilePreview 的 TEXT_EXTS 只含文档/数据类文本,不含代码扩展名,
  // 故远端 .ts 归 unsupported（与 previewForPath 的更宽文本清单存在已知分歧,留待
  // 渲染分类合并时统一）。此处锁定 3a 的行为保持。
  ["app.ts", "unsupported"],
  ["archive.zip", "unsupported"],
  ["photo.heic", "unsupported"],
];

describe("artifactRenderKind", () => {
  for (const [url, expected] of CASES) {
    it(`${url} → ${expected}`, () => {
      expect(artifactRenderKind(url)).toBe(expected);
    });
  }

  it("asWebpage 覆盖扩展名分类", () => {
    expect(artifactRenderKind("https://example.com/report.pdf", { asWebpage: true })).toBe("webpage");
    expect(artifactRenderKind("anything.png", { asWebpage: true })).toBe("webpage");
  });

  it("案例结果下载 URL 无扩展名 → unsupported，展示名 .pdf 才能判为 pdf", () => {
    expect(
      artifactRenderKind(
        "https://gw.example.com/asset/api/v1/admin/cases/abc/static-resource?resourceType=result",
      ),
    ).toBe("unsupported");
    expect(artifactRenderKind("MobileWork宣传物料全案.pdf")).toBe("pdf");
  });
});

/**
 * Panel B 的 OpenTargetPreview → 渲染注册表 kind（Phase 3c）。锁定枚举翻译:markdown/text
 * 都归 text(markdown 与否由渲染线索携带),browser→webpage,external→unsupported,其余同名。
 */
describe("renderKindForPreview", () => {
  const CASES: Array<[OpenTargetPreview, ArtifactRenderKind]> = [
    ["markdown", "text"],
    ["text", "text"],
    ["html", "html"],
    ["sheet", "sheet"],
    ["slides", "slide"],
    ["document", "doc"],
    ["image", "image"],
    ["video", "video"],
    ["pdf", "pdf"],
    ["browser", "webpage"],
    ["external", "unsupported"],
  ];
  for (const [preview, expected] of CASES) {
    it(`${preview} → ${expected}`, () => {
      expect(renderKindForPreview(preview)).toBe(expected);
    });
  }
});
