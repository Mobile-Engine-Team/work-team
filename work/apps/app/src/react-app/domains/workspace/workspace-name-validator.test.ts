import { describe, expect, test } from "bun:test";

import {
  validateWorkspaceName,
  workspaceNameFromPath,
} from "./workspace-name-validator";

describe("workspaceNameFromPath", () => {
  test("Windows 路径取末段", () => {
    expect(workspaceNameFromPath("D:\\projects\\MyWs")).toBe("MyWs");
  });

  test("POSIX 路径取末段", () => {
    expect(workspaceNameFromPath("/home/u/projects/my-ws")).toBe("my-ws");
  });

  test("尾部多余分隔符不影响提取", () => {
    expect(workspaceNameFromPath("D:\\projects\\MyWs\\\\")).toBe("MyWs");
    expect(workspaceNameFromPath("/home/u/my-ws/")).toBe("my-ws");
    expect(workspaceNameFromPath("/home/u/my-ws//\\")).toBe("my-ws");
  });

  test("无分隔符的纯名称原样返回", () => {
    expect(workspaceNameFromPath("MyWs")).toBe("MyWs");
  });

  test("两侧空白被裁剪", () => {
    expect(workspaceNameFromPath("  D:\\projects\\MyWs  ")).toBe("MyWs");
  });

  test("空输入返回空串", () => {
    expect(workspaceNameFromPath("")).toBe("");
    expect(workspaceNameFromPath("   ")).toBe("");
  });
});

describe("validateWorkspaceName", () => {
  const STORAGE_DIR = "C:\\mw\\workspaces";

  test("合法名称通过并返回裁剪后的名称", () => {
    expect(validateWorkspaceName("  My Project  ", [], STORAGE_DIR)).toEqual({
      valid: true,
      trimmedName: "My Project",
    });
  });

  test("空名与纯空白名 → empty", () => {
    expect(validateWorkspaceName("", [], STORAGE_DIR)).toEqual({ valid: false, error: "empty" });
    expect(validateWorkspaceName("   ", [], STORAGE_DIR)).toEqual({
      valid: false,
      error: "empty",
    });
  });

  test.each([
    "a/b",
    "a\\b",
    "a:b",
    "a*b",
    "?x",
    'q"uote',
    "<tag>",
    "a|b",
    ".",
    "..",
  ])("含文件系统非法字符/保留名 %j → invalid_chars", (name) => {
    expect(validateWorkspaceName(name, [], STORAGE_DIR)).toEqual({
      valid: false,
      error: "invalid_chars",
    });
  });

  test("默认存储位置下已有同名工作空间路径 → duplicate_in_default_storage", () => {
    // candidate = STORAGE_DIR + sep + "Proj"，归一化后与既有 path 相等
    expect(
      validateWorkspaceName(
        "Proj",
        ["C:\\other\\ws", "C:\\mw\\workspaces\\Proj"],
        STORAGE_DIR,
      ),
    ).toEqual({ valid: false, error: "duplicate_in_default_storage" });
  });

  test("重名校验只针对默认存储位置，其它目录的同名工作空间不拦截", () => {
    expect(
      validateWorkspaceName("Proj", ["C:\\elsewhere\\Proj"], STORAGE_DIR).valid,
    ).toBe(true);
  });
});
