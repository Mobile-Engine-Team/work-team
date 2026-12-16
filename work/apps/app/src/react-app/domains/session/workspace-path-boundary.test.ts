/**
 * 路径归属判定单测 —— 「在不在当前空间内」是全功能最要紧的一条判据：
 * 它决定弹窗说「改动都在当前空间文件夹内」还是「改动不在当前空间里」，
 * 也决定空间内新增能不能免询问。判错方向必须是「宁可说不在」。
 */

import { describe, expect, test } from "bun:test";
import {
  classifyPathLocation,
  isInsideWorkspace,
  isWorkspacePattern,
  personalFolderRef,
} from "./workspace-path-boundary";

const ROOT = "/home/me/workspace";

describe("classifyPathLocation —— 位置槽位", () => {
  test("工作区内：相对路径与根内绝对路径", () => {
    for (const path of ["src/index.ts", "./build", "a/b/c.txt", `${ROOT}/src/a.ts`]) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({ path, location: "workspace" });
    }
  });

  test("个人文件夹：`~` 下的桌面/下载（清单点名的那两个，有专门文案）", () => {
    for (const path of [
      "~/Desktop",
      "~/Desktop/*",
      "~/Downloads/a.zip",
      "/home/me/Desktop/x",
      "/Users/me/Downloads/x",
      "C:\\Users\\me\\Desktop\\x",
      "~/桌面/报告.docx",
    ]) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({ path, location: "personal" });
    }
  });

  test("其它个人文件夹：与桌面/下载同属个人，但具体是哪一类要能说出来", () => {
    for (const [path, kind] of [
      ["~/Documents/report.docx", "documents"],
      ["~/Pictures/a.png", "pictures"],
      ["~/Library/Application Support", "library"],
      ["~/Music", "music"],
      ["/home/me/文档/x.docx", "documents"],
    ] as const) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({
        path,
        location: "personal",
      });
      expect({ path, kind: personalFolderRef(path)?.kind ?? null }).toEqual({ path, kind });
    }
  });

  test("系统目录：/etc、/usr、/var、Windows 目录、macOS /Library", () => {
    for (const path of [
      "/etc/hosts",
      "/usr/local/bin/node",
      "/var/log/app.log",
      "/opt/app",
      "/Library/Fonts",
      "C:/Windows/System32",
      "C:\\Program Files\\app",
    ]) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({ path, location: "system" });
    }
  });

  test("整块磁盘：根与盘符根", () => {
    expect(classifyPathLocation("/", ROOT)).toBe("disk");
    expect(classifyPathLocation("C:/", ROOT)).toBe("disk");
  });

  test("空间外：既不在工作区、也不是个人/系统目录", () => {
    for (const path of ["/tmp/x", "/srv/data", "/home/other/project", "C:/temp"]) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({ path, location: "outside" });
    }
  });

  test("工作区根未知时：绝对路径不再被认作空间内", () => {
    expect(classifyPathLocation(`${ROOT}/src/a.ts`, null)).toBe("outside");
    expect(classifyPathLocation(`${ROOT}/src/a.ts`, undefined)).toBe("outside");
    expect(classifyPathLocation("~/Desktop", null)).toBe("personal");
  });

  test("解析不出取值的展开式一律算空间外：`%TEMP%` / `$env:TEMP` / `$HOME`", () => {
    // 重定向目标可以带 `$`（`echo x > $OUT` 走的是「重定向」拒绝档，不经过词法扫描），
    // 说成「在当前空间内」会让归属说明与事实相反。
    for (const path of ["%TEMP%/x", "$env:TEMP/x", "$OUT", "${DIR}/x", "$HOME/notes.md"]) {
      expect({ path, location: classifyPathLocation(path, ROOT) }).toEqual({ path, location: "outside" });
    }
  });
});

describe("personalFolderRef —— 点名真实文件夹", () => {
  test("类别取家目录之后的第一段（中英写法都认），解不出返回 null", () => {
    for (const [path, kind] of [
      ["~/Desktop/x", "desktop"],
      ["~/桌面/x", "desktop"],
      ["~/Downloads/a (2)", "downloads"],
      ["~/视频/x", "movies"],
      ["~/影片/x", "movies"],
      ["~/文稿/x", "documents"],
      ["~", null],
      ["~/.config/app.json", null],
      ["/etc/hosts", null],
      ["src/index.ts", null],
    ] as const) {
      expect({ path, kind: personalFolderRef(path)?.kind ?? null }).toEqual({ path, kind });
    }
  });

  test("只有「就是那个文件夹本身」才算 itself（`~/下载` 算，`~/下载/x` 不算）", () => {
    for (const [path, itself] of [
      ["~/Downloads", true],
      ["~/Downloads/", true],
      ["~/文档", true],
      ["~/文档/x.docx", false],
      ["~/Desktop/x", false],
    ] as const) {
      expect({ path, itself: personalFolderRef(path)?.itself ?? null }).toEqual({ path, itself });
    }
  });

  test("本地化原名照抄（中文名各平台叫法不同），英文名交给 i18n", () => {
    for (const [path, name] of [
      ["~/视频/x", "视频"],
      ["~/影片/x", "影片"],
      ["~/Desktop/x", undefined],
      ["~/Downloads/x", undefined],
    ] as const) {
      expect({ path, name: personalFolderRef(path)?.localizedName }).toEqual({ path, name });
    }
  });

  test("Windows / macOS / Linux 的家目录写法都认：盘符、`/Users`、`/home`、`%USERPROFILE%`、OneDrive 重定向", () => {
    for (const [path, kind] of [
      ["C:\\Users\\me\\Desktop\\x", "desktop"],
      ["C:\\Users\\me\\文档\\x", "documents"],
      ["C:\\Users\\me\\OneDrive\\Desktop\\x", "desktop"],
      ['C:\\Users\\me\\OneDrive - Contoso\\桌面\\x', "desktop"],
      ["%USERPROFILE%\\Desktop\\x", "desktop"],
      ["/Users/me/Documents/x", "documents"],
      ["/Users/me/Desktop/x", "desktop"],
      ["/home/me/下载/x", "downloads"],
    ] as const) {
      expect({ path, kind: personalFolderRef(path)?.kind ?? null }).toEqual({ path, kind });
    }
    // 共享账户目录不是某个人的家目录。
    for (const path of ["C:\\Users\\Public\\Desktop\\x", "/Users/Shared/Desktop/x"]) {
      expect({ path, ref: personalFolderRef(path) }).toEqual({ path, ref: null });
    }
  });

  test("Git Bash（MSYS）盘符形态只在工作区根是盘符形态时改写", () => {
    const windowsRoot = "C:\\Users\\me\\Work\\demo";
    expect(personalFolderRef("/c/Users/me/Desktop/x", windowsRoot)?.kind).toBe("desktop");
    expect(personalFolderRef("/c/Users/me/Desktop/x", "/Users/me/Work/demo")).toBeNull();
  });
});

describe("isInsideWorkspace / isWorkspacePattern", () => {
  test("工作区内判定按目录身份归一后比较", () => {
    expect(isInsideWorkspace(`${ROOT}/src/a.ts`, ROOT)).toBe(true);
    expect(isInsideWorkspace(ROOT, ROOT)).toBe(true);
    expect(isInsideWorkspace("/home/me/workspace-other/a.ts", ROOT)).toBe(false);
    expect(isInsideWorkspace("/etc/hosts", ROOT)).toBe(false);
  });

  test("`~` 不是相对路径（早期按相对路径处理 = 把出空间操作误判成空间内）", () => {
    expect(isWorkspacePattern("~/Desktop/x", ROOT)).toBe(false);
    expect(isWorkspacePattern("~", ROOT)).toBe(false);
  });

  test("相对路径算在内；`..` 一律不算", () => {
    expect(isWorkspacePattern("src/a.ts", ROOT)).toBe(true);
    expect(isWorkspacePattern("../outside.txt", ROOT)).toBe(false);
    expect(isWorkspacePattern("src/../../etc/passwd", ROOT)).toBe(false);
    expect(isWorkspacePattern("src/a.ts", null)).toBe(true);
    expect(isWorkspacePattern(`${ROOT}/a.ts`, null)).toBe(false);
  });
});
