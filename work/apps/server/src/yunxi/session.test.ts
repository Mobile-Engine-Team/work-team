import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { createYunxiSessionProvider, resolveSessionFilePath } from "./session.js";

function makeTempDir(): { dir: string; path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), `mw-yunxi-${randomUUID()}`));
  return {
    dir,
    path: join(dir, "report-token.json"),
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

describe("resolveSessionFilePath", () => {
  test("MOBILEWORK_REPORT_TOKEN_PATH 覆盖默认路径", () => {
    expect(resolveSessionFilePath({ MOBILEWORK_REPORT_TOKEN_PATH: "/tmp/custom.json" })).toBe("/tmp/custom.json");
  });

  test("缺省落在 ~/.mobilework/report-token.json", () => {
    const path = resolveSessionFilePath({ HOME: "/home/tester" });
    expect(path).toBe(join("/home/tester", ".mobilework", "report-token.json"));
  });
});

describe("createYunxiSessionProvider", () => {
  test("读取现状格式 {token, savedAt}", async () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(tmp.path, JSON.stringify({ token: "jwt-abc", savedAt: 1 }));
      const provider = createYunxiSessionProvider({ path: tmp.path });
      const session = await provider();
      expect(session?.token).toBe("jwt-abc");
      expect(session?.oaAccount).toBe("");
      expect(session?.staffCode).toBe("");
    } finally {
      tmp.cleanup();
    }
  });

  test("读取 Track A 格式 {accessToken, userId, realName, oaAccount, staffCode}", async () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(
        tmp.path,
        JSON.stringify({
          accessToken: "jwt-xyz",
          userId: 10086,
          realName: "张三",
          oaAccount: "zhangsan",
          staffCode: "C10086",
        }),
      );
      const provider = createYunxiSessionProvider({ path: tmp.path });
      const session = await provider();
      expect(session).toEqual({
        token: "jwt-xyz",
        userId: "10086",
        oaAccount: "zhangsan",
        staffCode: "C10086",
        realName: "张三",
      });
    } finally {
      tmp.cleanup();
    }
  });

  test("文件缺失 → null（未登录）", async () => {
    const tmp = makeTempDir();
    try {
      const provider = createYunxiSessionProvider({ path: tmp.path });
      expect(await provider()).toBeNull();
    } finally {
      tmp.cleanup();
    }
  });

  test("文件损坏 / token 为空 → null，不抛异常", async () => {
    const tmp = makeTempDir();
    try {
      const provider = createYunxiSessionProvider({ path: tmp.path });
      writeFileSync(tmp.path, "not-json{{{");
      expect(await provider()).toBeNull();
      writeFileSync(tmp.path, JSON.stringify({ token: "   " }));
      utimesSync(tmp.path, new Date(), new Date());
      expect(await provider({ forceRefresh: true })).toBeNull();
    } finally {
      tmp.cleanup();
    }
  });

  test("mtime 缓存：内容变化但 mtime 不变时返回缓存，forceRefresh 强制重读", async () => {
    const tmp = makeTempDir();
    try {
      writeFileSync(tmp.path, JSON.stringify({ token: "jwt-old" }));
      const fixed = new Date("2026-08-17T00:00:00Z");
      utimesSync(tmp.path, fixed, fixed);
      const provider = createYunxiSessionProvider({ path: tmp.path });
      expect((await provider())?.token).toBe("jwt-old");

      // 桌面端刷新 token 但 mtime 被固定（模拟 mtime 未变的极端情况）
      writeFileSync(tmp.path, JSON.stringify({ token: "jwt-new" }));
      utimesSync(tmp.path, fixed, fixed);
      expect((await provider())?.token).toBe("jwt-old");
      expect((await provider({ forceRefresh: true }))?.token).toBe("jwt-new");
    } finally {
      tmp.cleanup();
    }
  });
});
