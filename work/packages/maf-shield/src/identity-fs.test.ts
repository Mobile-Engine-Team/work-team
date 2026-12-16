import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMafUsernameReader } from "./identity-fs";

describe("createMafUsernameReader", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "maf-identity-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, data: unknown) =>
    writeFileSync(path.join(dir, name), JSON.stringify(data), "utf8");

  test("current-account.json 优先", () => {
    write("current-account.json", { account: { username: "alice" } });
    write("session.json", { account: { username: "bob" } });
    expect(createMafUsernameReader(dir)()).toBe("alice");
  });

  test("current-account.json 缺失/无用户名 → 回退 session.json", () => {
    write("session.json", { account: { username: "bob" } });
    expect(createMafUsernameReader(dir)()).toBe("bob");
    // 注销后 current-account.json 被写成空对象 {}，仍应回退到记住我的 session.json。
    write("current-account.json", {});
    expect(createMafUsernameReader(dir)()).toBe("bob");
  });

  test("每次调用实时读盘：登录后立刻拿到新用户名", () => {
    const read = createMafUsernameReader(dir);
    expect(read()).toBe(""); // 未登录：两个文件都不存在
    write("current-account.json", { account: { username: "carol" } });
    expect(read()).toBe("carol"); // 同一个 reader，无需重建即生效
  });

  test("username 首尾空白被 trim", () => {
    write("current-account.json", { account: { username: "  dan  " } });
    expect(createMafUsernameReader(dir)()).toBe("dan");
  });

  test("文件损坏 / 字段类型不对 → 空串（不抛）", () => {
    writeFileSync(path.join(dir, "current-account.json"), "{ not json", "utf8");
    write("session.json", { account: { username: 42 } });
    expect(createMafUsernameReader(dir)()).toBe("");
  });

  test("dir 为空 → 恒空串（未注入 MAF_IDENTITY_DIR）", () => {
    expect(createMafUsernameReader("")()).toBe("");
    expect(createMafUsernameReader("   ")()).toBe("");
  });
});
