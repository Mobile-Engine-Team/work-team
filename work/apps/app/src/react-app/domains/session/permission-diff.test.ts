/**
 * 差异摘要契约（SRS 4.1.10）：文件数、增删行数与关键片段；取不到时不编造。
 */
import { describe, expect, test } from "bun:test";

import { summarizePermissionDiff } from "./permission-diff";

describe("summarizePermissionDiff", () => {
  test("统一 diff：多文件计数与片段", () => {
    const diff = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1,2 @@",
      "-old",
      "+new",
      "+added",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1 +1 @@",
      "-gone",
      "+kept",
    ].join("\n");
    const summary = summarizePermissionDiff({ diff });
    expect(summary).toMatchObject({ files: 2, additions: 3, deletions: 2 });
    expect(summary?.snippet).toContain("+new");
  });

  test("批量补丁的 files[].diff 累加", () => {
    const summary = summarizePermissionDiff({
      files: [
        { diff: "--- a\n+++ b\n@@ -0,0 +1 @@\n+x\n" },
        { diff: "--- a\n+++ b\n@@ -1 +0,0 @@\n-y\n" },
      ],
    });
    expect(summary).toMatchObject({ files: 2, additions: 1, deletions: 1 });
  });

  test("write 的结构化 filediff", () => {
    const summary = summarizePermissionDiff({
      filediff: { file: "/w/a.ts", before: "", after: "one\ntwo\n", additions: 2, deletions: 0 },
    });
    expect(summary).toMatchObject({ files: 1, additions: 2, deletions: 0 });
    expect(summary?.snippet).toContain("+one");
  });

  test("没有差异数据时返回 undefined", () => {
    expect(summarizePermissionDiff({})).toBeUndefined();
    expect(summarizePermissionDiff({ filediff: { additions: "2" } })).toBeUndefined();
  });
});
