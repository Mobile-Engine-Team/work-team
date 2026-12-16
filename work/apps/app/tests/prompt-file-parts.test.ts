import { describe, expect, test } from "bun:test";

import { firstLineLocalFileParts, toFileUrl } from "../src/react-app/domains/session/sync/prompt-file-parts";
import { getSlashCommandQuery, parseSlashCommandInvocation } from "../src/react-app/domains/session/surface/composer/slash-command";

describe("first-line local file parts", () => {
  test("detects tilde paths in the first line", () => {
    const parts = firstLineLocalFileParts(
      "check ~/code/research/openwork-users/list.csv\nits a list of unique email domains",
      "/Users/omar/code/openwork",
    );

    expect(parts).toEqual([
      {
        type: "file",
        mime: "text/plain",
        url: "file:///Users/omar/code/research/openwork-users/list.csv",
        filename: "list.csv",
      },
    ]);
  });

  test("only detects paths from the first line", () => {
    const parts = firstLineLocalFileParts(
      "summarize this\n~/code/research/openwork-users/list.csv",
      "/Users/omar/code/openwork",
    );

    expect(parts).toEqual([]);
  });

  test("does not treat URL paths as local files", () => {
    const parts = firstLineLocalFileParts(
      "check https://example.com/research/list.csv",
      "/Users/omar/code/openwork",
    );

    expect(parts).toEqual([]);
  });

  test("detects Windows absolute paths in the first line", () => {
    expect(firstLineLocalFileParts("check C:\\Users\\omar\\list.csv", "C:/Users/omar/code/openwork")).toEqual([
      {
        type: "file",
        mime: "text/plain",
        url: "file:///C:/Users/omar/list.csv",
        filename: "list.csv",
      },
    ]);

    expect(firstLineLocalFileParts("check C:/Users/omar/list.csv", "C:/Users/omar/code/openwork")).toEqual([
      {
        type: "file",
        mime: "text/plain",
        url: "file:///C:/Users/omar/list.csv",
        filename: "list.csv",
      },
    ]);
  });

  // 现场回归（2026-09-30 ck-20260820-1033）：未引用的 Windows 路径含空格时，
  // 此前在第一个空格处截断（D:\0 RPA产品运营\… 只取到 D:\0），引擎读不到，
  // 整个会话被标成失败。现在空格只要还能接出路径分隔符就算路径内部字符。
  test("detects unquoted Windows paths containing spaces when a separator follows", () => {
    const text = "D:\\0 RPA产品运营\\000 党建领域\\数智员工党建会议记录转写\\数据 这里面有第二党小组的录音文件，完成党建标准化会议记录生成";
    const parts = firstLineLocalFileParts(text, "C:/Users/Lenovo/MobileWork");
    const expected = "D:/0 RPA产品运营/000 党建领域/数智员工党建会议记录转写/数据";
    expect(parts).toEqual([
      {
        type: "file",
        mime: "text/plain",
        url: toFileUrl(expected),
        filename: "数据",
      },
    ]);
  });

  test("detects Windows file paths with spaces in intermediate directories", () => {
    expect(firstLineLocalFileParts("check C:\\my notes\\todo.txt", "C:/Users/omar")).toEqual([
      {
        type: "file",
        mime: "text/plain",
        url: "file:///C:/my%20notes/todo.txt",
        filename: "todo.txt",
      },
    ]);
  });

  // 已知局限：末段自身含空格且其后再无分隔符时仍会截断——无引号路径的空格
  // 天然有歧义，该残例交给引擎「Did you mean」建议兜底（模型可自行恢复）。
  test("truncates at a trailing space that leads nowhere path-like", () => {
    const parts = firstLineLocalFileParts("打开 D:\\0 RPA产品运营 转写一下", "C:/Users/Lenovo/MobileWork");
    expect(parts.map((part) => part.url)).toEqual(["file:///D:/0"]);
  });
});

describe("slash-command parsing", () => {
  test("parses command invocations", () => {
    expect(parseSlashCommandInvocation("/compact")).toEqual({ name: "compact", arguments: "" });
    expect(parseSlashCommandInvocation("/review this diff")).toEqual({ name: "review", arguments: "this diff" });
  });

  test("does not parse absolute file paths as commands", () => {
    expect(parseSlashCommandInvocation("/Users/omar/code/openwork/apps/app/src/file.ts\nwhy does this fail?")).toBeNull();
    expect(getSlashCommandQuery("/Users/omar/code/file.ts")).toBeNull();
  });
});
