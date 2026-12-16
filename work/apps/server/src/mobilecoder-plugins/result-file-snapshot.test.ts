import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("result file snapshot", () => {
  let worktree = "";

  beforeEach(async () => {
    worktree = await mkdtemp(join(tmpdir(), "mw-result-snapshot-"));
  });

  afterEach(async () => {
    if (worktree) await rm(worktree, { recursive: true, force: true });
  });

  it("只返回本轮新建或修改的标准交付文件", async () => {
    const {
      captureResultFileSnapshot,
      diffResultFileSnapshots,
    } = await import("./result-file-snapshot.js");

    await writeFile(join(worktree, "existing.xlsx"), "old");
    await writeFile(join(worktree, "unchanged.pdf"), "same");
    const before = await captureResultFileSnapshot(worktree);

    await writeFile(join(worktree, "existing.xlsx"), "new-content");
    await writeFile(join(worktree, "report.docx"), "report");
    const after = await captureResultFileSnapshot(worktree);

    expect(diffResultFileSnapshots(before, after)).toEqual([
      "existing.xlsx",
      "report.docx",
    ]);
  });

  it("包含标准成果扩展名并排除运行目录、源码和临时文件", async () => {
    const { captureResultFileSnapshot } = await import("./result-file-snapshot.js");

    const included = [
      "note.md",
      "plain.txt",
      "legacy.doc",
      "report.docx",
      "copy.rtf",
      "data.csv",
      "legacy.xls",
      "book.xlsx",
      "legacy.ppt",
      "deck.pptx",
      "paper.pdf",
      "page.html",
      "legacy-page.htm",
      "image.png",
      "photo.jpg",
      "photo.jpeg",
      "motion.gif",
      "preview.webp",
      "vector.svg",
    ];
    for (const path of included) await writeFile(join(worktree, path), path);

    const excluded = [
      [".git", "hidden.md"],
      [".mobilework/outbox", "old.pdf"],
      ["node_modules/pkg", "a.png"],
      ["dist", "a.pdf"],
      ["build", "a.xlsx"],
      ["cache", "cached.docx"],
      ["tmp", "temp.pdf"],
    ];
    for (const [directory, name] of excluded) {
      const target = join(worktree, directory);
      await mkdir(target, { recursive: true });
      await writeFile(join(target, name), name);
    }
    await writeFile(join(worktree, ".temp.docx"), "temp");
    await writeFile(join(worktree, "draft.lock"), "lock");
    await writeFile(join(worktree, "source.ts"), "source");

    const snapshot = await captureResultFileSnapshot(worktree);

    expect([...snapshot.keys()].sort()).toEqual(included.sort());
  });
});
