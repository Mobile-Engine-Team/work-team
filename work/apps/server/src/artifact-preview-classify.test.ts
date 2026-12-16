import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";

import { resolveWorkspaceArtifactTargets } from "./server.js";

/**
 * server 端交付物 preview 分类(`artifactPreviewForPath`,经 exported 的
 * `resolveWorkspaceArtifactTargets` 回填到 `preview`)必须与前端 `previewForPath`
 * （apps/app 的 open-target.ts）逐项一致(Phase 2)。这张表与前端
 * `preview-classify.test.ts` 完全相同——任一侧漂移即报警。
 *
 * preview 由路径的扩展名派生,与文件是否存在无关,故用只读 tmpdir 作工作区根、
 * 不落任何文件即可断言。
 */
const CASES: Array<[string, string]> = [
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

describe("artifactPreviewForPath（server 回填,须与前端一致）", () => {
  const ws = tmpdir();
  for (const [path, expected] of CASES) {
    it(`${path} → ${expected}`, async () => {
      const resolved = await resolveWorkspaceArtifactTargets(ws, [
        { kind: "file", value: path, confidence: 1, reason: "test" },
      ]);
      expect(resolved[0]?.preview).toBe(expected);
    });
  }
});
