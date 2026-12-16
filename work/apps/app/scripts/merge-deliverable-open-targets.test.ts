import { describe, expect, it } from "bun:test";

import {
  fileTargetFromCatalogPath,
  mergeDeliverableOpenTargets,
  mergeResolvedDeliverableOpenTargets,
  resultFilePathsFromOpenTargets,
  selectWorkbenchDeliverableTargets,
  type OpenTarget,
} from "../src/react-app/domains/session/artifacts/open-target";

function scrapeFile(path: string, reason = "write tool metadata"): OpenTarget {
  return {
    ...fileTargetFromCatalogPath(path),
    reason,
    confidence: 95,
  };
}

function resultFile(path: string): OpenTarget {
  return {
    ...fileTargetFromCatalogPath(path),
    reason: "result_file metadata",
    confidence: 100,
  };
}

describe("mergeDeliverableOpenTargets", () => {
  it("dedupes scrape story.md against outbox .mobilework/outbox/ses/story.md, keeping outbox", () => {
    const outbox = [fileTargetFromCatalogPath(".mobilework/outbox/ses_1/story.md")];
    const scrape = [scrapeFile("story.md")];
    const merged = mergeDeliverableOpenTargets({ preferred: outbox, supplemental: scrape });
    expect(merged).toHaveLength(1);
    expect(merged[0]?.value).toBe(".mobilework/outbox/ses_1/story.md");
  });

  it("keeps scrape when outbox is empty (fallback)", () => {
    const scrape = [scrapeFile("story.md")];
    const merged = mergeDeliverableOpenTargets({ preferred: [], supplemental: scrape });
    expect(merged.map((t) => t.value)).toEqual(["story.md"]);
  });

  it("keeps outbox-only deliverables", () => {
    const outbox = [fileTargetFromCatalogPath(".mobilework/outbox/ses_1/final.md")];
    const merged = mergeDeliverableOpenTargets({ preferred: outbox, supplemental: [] });
    expect(merged.map((t) => t.value)).toEqual([".mobilework/outbox/ses_1/final.md"]);
  });

  it("keeps two distinct basenames as two entries", () => {
    const outbox = [
      fileTargetFromCatalogPath(".mobilework/outbox/ses_1/a.md"),
      fileTargetFromCatalogPath(".mobilework/outbox/ses_1/b.md"),
    ];
    const scrape = [scrapeFile("a.md"), scrapeFile("notes.txt")];
    const merged = mergeDeliverableOpenTargets({ preferred: outbox, supplemental: scrape });
    expect(merged.map((t) => t.name).sort()).toEqual(["a.md", "b.md", "notes.txt"]);
    expect(merged.find((t) => t.name === "a.md")?.value).toBe(".mobilework/outbox/ses_1/a.md");
  });
});

describe("mergeResolvedDeliverableOpenTargets", () => {
  const outboxStory = fileTargetFromCatalogPath(".mobilework/outbox/ses_1/story.md");

  it("本地新记录以服务端列出的源文件为唯一目标", () => {
    const source = { ...resultFile("story.md"), exists: true };
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "story.md", targets: [source] },
      catalogSnapshot: { fingerprint: "catalog", targets: [source] },
    });

    expect(merged).toHaveLength(1);
    expect(merged[0]?.value).toBe("story.md");
  });

  it("服务端目录就绪时即使对话核验仍在加载也发布目录；目录未就绪则空", () => {
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "", targets: [] },
      catalogSnapshot: { fingerprint: "catalog", targets: [outboxStory] },
    });
    expect(merged.map((target) => target.value)).toEqual([
      ".mobilework/outbox/ses_1/story.md",
    ]);

    const catalogPending = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "story.md", targets: [] },
      catalogSnapshot: { fingerprint: "", targets: [outboxStory] },
    });
    expect(catalogPending).toEqual([]);
  });

  it("新源文件丢失时服务端不列旧副本，前端也不恢复不存在的核验目标", () => {
    const missingSource = { ...resultFile("story.md"), exists: false };
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "story.md", targets: [missingSource] },
      catalogSnapshot: { fingerprint: "catalog", targets: [] },
    });

    expect(merged).toEqual([]);
  });

  it("历史记录即使仍能核验旧 outputPaths，也以服务端列出的 outbox 为准", () => {
    const legacySource = { ...resultFile("story.md"), exists: true };
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "story.md", targets: [legacySource] },
      catalogSnapshot: { fingerprint: "catalog", targets: [outboxStory] },
    });

    expect(merged.map((target) => target.value)).toEqual([
      ".mobilework/outbox/ses_1/story.md",
    ]);
  });

  it("混合升级任务逐文件采用目录中的 source 与历史 outbox", () => {
    const sourceNew = { ...resultFile("new.md"), exists: true };
    const oldSource = { ...resultFile("old.md"), exists: true };
    const oldOutbox = fileTargetFromCatalogPath(".mobilework/outbox/ses_1/old.md");
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "mixed",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "mixed", targets: [sourceNew, oldSource] },
      catalogSnapshot: { fingerprint: "catalog", targets: [sourceNew, oldOutbox] },
    });

    expect(merged.map((target) => target.value).sort()).toEqual([
      ".mobilework/outbox/ses_1/old.md",
      "new.md",
    ]);
  });

  it("does not leak a previous task's verified targets while the next task resolves", () => {
    const previousSource = { ...resultFile("previous.md"), exists: true };
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "next.md",
      currentCatalogFingerprint: "next-catalog",
      verifiedSnapshot: { fingerprint: "previous.md", targets: [previousSource] },
      catalogSnapshot: {
        fingerprint: "next-catalog",
        targets: [fileTargetFromCatalogPath(".mobilework/outbox/ses_2/next.md")],
      },
    });

    // 目录已指向下一任务：发布目录项；过期核验不得作为补充混入。
    expect(merged.map((target) => target.value)).toEqual([
      ".mobilework/outbox/ses_2/next.md",
    ]);
    expect(merged.some((target) => target.value === "previous.md")).toBe(false);
  });

  it("远程目录以可读取的 outbox 为目标，即使 transcript 里仍有源路径", () => {
    const source = { ...resultFile("story.md"), exists: true };
    const merged = mergeResolvedDeliverableOpenTargets({
      currentVerifiedFingerprint: "story.md",
      currentCatalogFingerprint: "catalog",
      verifiedSnapshot: { fingerprint: "story.md", targets: [source] },
      catalogSnapshot: { fingerprint: "catalog", targets: [outboxStory] },
    });

    expect(merged).toHaveLength(1);
    expect(merged[0]?.value).toBe(".mobilework/outbox/ses_1/story.md");
  });
});

describe("selectWorkbenchDeliverableTargets", () => {
  it("filters to explicit result_file logical matches and drops unrelated scrape", () => {
    const merged = mergeDeliverableOpenTargets({
      preferred: [fileTargetFromCatalogPath(".mobilework/outbox/ses_1/report.docx")],
      supplemental: [scrapeFile("scratch.md"), scrapeFile("report.docx")],
    });
    const selected = selectWorkbenchDeliverableTargets({
      merged,
      explicitResultFilePaths: ["report.docx"],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]?.name).toBe("report.docx");
  });

  it("falls back to already-deduped merged when absolute explicit path no longer matches ids", () => {
    const merged = mergeDeliverableOpenTargets({
      preferred: [fileTargetFromCatalogPath(".mobilework/outbox/ses_1/story.md")],
      supplemental: [scrapeFile("story.md")],
    });
    // explicit 仍是 resolve 前的绝对路径；matchFileTargetByPath 靠 basename 命中 outbox。
    const selected = selectWorkbenchDeliverableTargets({
      merged,
      explicitResultFilePaths: ["/Users/x/ws/ses/story.md"],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]?.value).toBe(".mobilework/outbox/ses_1/story.md");
  });

  it("falls back to merged (not a raw dual-source union) when nothing matches", () => {
    const merged = mergeDeliverableOpenTargets({
      preferred: [fileTargetFromCatalogPath(".mobilework/outbox/ses_1/story.md")],
      supplemental: [scrapeFile("story.md")],
    });
    const selected = selectWorkbenchDeliverableTargets({
      merged,
      explicitResultFilePaths: ["totally-other.pdf"],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]?.value).toBe(".mobilework/outbox/ses_1/story.md");
  });
});

describe("resultFilePathsFromOpenTargets", () => {
  it("collects unique result_file metadata paths by value", () => {
    const paths = resultFilePathsFromOpenTargets([
      resultFile("story.md"),
      scrapeFile("scratch.md"),
      resultFile("story.md"),
      resultFile("deck.pptx"),
    ]);
    expect(paths).toEqual(["story.md", "deck.pptx"]);
  });
});
