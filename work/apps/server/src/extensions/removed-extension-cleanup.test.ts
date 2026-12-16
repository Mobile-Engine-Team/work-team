import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cleanupRemovedExtensionData } from "./removed-extension-cleanup.js";

/**
 * Google Workspace 扩展移除后，已连接过的用户磁盘上仍留有 OAuth 令牌库与加密密钥，
 * 而管理它们的代码已不存在。这里锁的是：残留必须被删干净、没有残留时不能谎报、
 * 且任何一种情况都不能抛（清理不该阻断服务端启动）。
 */
describe("cleanupRemovedExtensionData", () => {
  test("删掉 google-workspace 的残留凭据目录（含子文件）", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "mw-cleanup-"));
    const target = join(configDir, "extensions", "google-workspace");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "oauth.vault"), "encrypted");
    writeFileSync(join(target, "oauth.key"), "secret");

    const removed = await cleanupRemovedExtensionData(configDir);

    expect(removed).toEqual([target]);
    expect(existsSync(target)).toBe(false);
  });

  test("没有残留时返回空数组 —— 不能把「本来就没有」谎报成「删掉了」", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "mw-cleanup-none-"));
    expect(await cleanupRemovedExtensionData(configDir)).toEqual([]);
  });

  test("不动同级的其他扩展目录", async () => {
    const configDir = mkdtempSync(join(tmpdir(), "mw-cleanup-sibling-"));
    const removedDir = join(configDir, "extensions", "google-workspace");
    const keptDir = join(configDir, "extensions", "openai-image-gen");
    mkdirSync(removedDir, { recursive: true });
    mkdirSync(keptDir, { recursive: true });
    writeFileSync(join(keptDir, "state.json"), "{}");

    await cleanupRemovedExtensionData(configDir);

    expect(existsSync(removedDir)).toBe(false);
    expect(existsSync(keptDir)).toBe(true);
  });

  test("configDir 根本不存在时也不抛 —— 清理不能阻断启动", async () => {
    const missing = join(tmpdir(), "mw-cleanup-missing-dir-does-not-exist");
    expect(await cleanupRemovedExtensionData(missing)).toEqual([]);
  });
});
