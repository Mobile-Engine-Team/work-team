import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listArtifacts, resolveWorkspaceArtifactTargets } from "./server.js";
import type { ResultFileRecord } from "./result-file-records.js";

/**
 * 回归:`GET /workspace/:id/artifacts` 返回的 `path` 必须相对 **workspace 根**
 * （带 `.mobilework/outbox/` 前缀）,前端据此走 `/files/raw` 预览才能命中文件。
 * 历史上 `path` 相对 outbox 根（如 `ses_abc/report.xlsx`）,被前端当作工作区相对
 * 路径去下载 → 落在工作区根找不到 → 交付卡「预览」按钮点开 404。
 *
 * `/files/raw` 与 `/artifacts/resolve` 都用「workspace 根 + resolveSafeChildPath +
 * exists」这套基准,故用导出的 resolveWorkspaceArtifactTargets 断言 path 的可解析性
 * 等价于 /files/raw 能否命中。
 */
describe("listArtifacts path 基准", () => {
  let ws = "";

  beforeEach(async () => {
    ws = await mkdtemp(join(tmpdir(), "mw-list-artifacts-"));
  });

  afterEach(async () => {
    if (ws) await rm(ws, { recursive: true, force: true });
  });

  it("outbox:path 相对 workspace 根,且可按 workspace 根解析命中（= /files/raw 可预览）", async () => {
    const outboxRoot = join(ws, ".mobilework", "outbox");
    await mkdir(join(outboxRoot, "ses_abc"), { recursive: true });
    await writeFile(join(outboxRoot, "ses_abc", "report.xlsx"), "x");

    const items = await listArtifacts(outboxRoot, { pathRoot: ws });
    expect(items).toHaveLength(1);
    expect(items[0]!.path).toBe(".mobilework/outbox/ses_abc/report.xlsx");

    const resolved = await resolveWorkspaceArtifactTargets(ws, [
      { kind: "file", value: items[0]!.path, confidence: 1, reason: "catalog" },
    ]);
    expect(resolved[0]?.exists).toBe(true);
  });

  it("回归:旧的 outbox 相对路径（无前缀）按 workspace 根解析会 miss —— 即修复前的 404 根因", async () => {
    const outboxRoot = join(ws, ".mobilework", "outbox");
    await mkdir(join(outboxRoot, "ses_abc"), { recursive: true });
    await writeFile(join(outboxRoot, "ses_abc", "report.xlsx"), "x");

    const resolved = await resolveWorkspaceArtifactTargets(ws, [
      { kind: "file", value: "ses_abc/report.xlsx", confidence: 1, reason: "catalog" },
    ]);
    expect(resolved[0]?.exists).toBe(false);
  });

  it("不传 pathRoot:path 相对 root（inbox 复用此函数,语义不变）", async () => {
    const inboxRoot = join(ws, ".mobilework", "inbox");
    await mkdir(join(inboxRoot, "ses_x"), { recursive: true });
    await writeFile(join(inboxRoot, "ses_x", "upload.pdf"), "x");

    const items = await listArtifacts(inboxRoot);
    expect(items).toHaveLength(1);
    expect(items[0]!.path).toBe("ses_x/upload.pdf");
  });

  it("只有 source 记录 delivered 中成功登记的工作区外绝对路径可以解析", async () => {
    const outside = await mkdtemp(join(tmpdir(), "mw-source-artifact-"));
    const deliveredPath = join(outside, "delivered.md");
    const requestedButSkippedPath = join(outside, "skipped.md");
    await writeFile(deliveredPath, "# delivered\n");
    await writeFile(requestedButSkippedPath, "# skipped\n");
    const records: ResultFileRecord[] = [{
      deliveryMode: "source",
      delivered: [deliveredPath],
      outputPaths: [deliveredPath, requestedButSkippedPath],
    }];

    try {
      const withoutRegistration = await resolveWorkspaceArtifactTargets(ws, [
        { kind: "file", value: deliveredPath, confidence: 100 },
      ]);
      expect(withoutRegistration).toEqual([]);

      const resolved = await resolveWorkspaceArtifactTargets(ws, [
        { kind: "file", value: deliveredPath, confidence: 100 },
        { kind: "file", value: requestedButSkippedPath, confidence: 100 },
      ], { resultFileRecords: records });
      expect(resolved).toHaveLength(1);
      expect(resolved[0]).toMatchObject({
        value: deliveredPath,
        exists: true,
        preview: "markdown",
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
