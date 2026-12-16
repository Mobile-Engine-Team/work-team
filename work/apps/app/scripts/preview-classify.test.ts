import { describe, expect, it } from "bun:test";

import { previewForPath, type OpenTargetPreview } from "../src/react-app/domains/session/artifacts/open-target";

/**
 * 前端交付物 preview 分类的唯一事实源(Phase 2)。这张映射表必须与 server 端
 * `artifactPreviewForPath`（apps/server/src/server.ts）逐项一致——server 侧的
 * `artifact-preview-classify.test.ts` 断言同一张表,任一侧改动、两测之一即报警。
 */
const CASES: Array<[string, OpenTargetPreview]> = [
  ["report.md", "markdown"],
  ["a/b/notes.markdown", "markdown"],
  ["data.csv", "sheet"],
  ["sheet.tsv", "sheet"],
  ["book.xlsx", "sheet"],
  ["macro.xlsm", "sheet"],
  ["legacy.xls", "sheet"],
  ["deck.pptx", "slides"],
  ["keynote.key", "slides"],
  ["pic.png", "image"],
  ["photo.jpeg", "image"],
  ["clip.mp4", "video"],
  ["movie.mov", "video"],
  ["screen.webm", "video"],
  ["phone.m4v", "video"],
  ["old.ogv", "video"],
  ["doc.pdf", "pdf"],
  ["page.html", "html"],
  ["notes.txt", "text"],
  ["app.ts", "text"],
  ["config.yaml", "text"],
  ["paper.docx", "document"],
  ["legacy.doc", "document"],
  ["REPORT.DOC", "document"],
  ["macro.docm", "document"],
  ["mind.markmap", "mindmap"],
  ["archive.zip", "external"],
  ["photo.heic", "external"],
];

describe("previewForPath（前端唯一事实源）", () => {
  for (const [path, expected] of CASES) {
    it(`${path} → ${expected}`, () => {
      expect(previewForPath(path)).toBe(expected);
    });
  }
});
