import { describe, expect, test } from "bun:test";

import {
  SANDBOX_POLICY_USER_LIMIT,
  checkSandboxPath,
  countSandboxUserEntries,
  findSandboxDuplicatePair,
  findSandboxNestedPair,
  isSandboxUserEntry,
  sameSandboxEntries,
  sandboxBlacklistVerdict,
  toBlacklistDispositionInput,
  toOtherDispositionInput,
  toOtherDispositionOption,
  toReadDispositionInput,
  toReadDispositionOption,
  toSandboxPolicyInput,
} from "./rules";

/** 空名单基线：录入写法按沙箱所在系统收窄（Linux 只收正斜杠、Windows 只收反斜杠）。 */
const EMPTY_POSIX = { sameList: [], otherList: [], kind: "blacklist", platform: "posix" } as const;
const EMPTY_WINDOWS = { ...EMPTY_POSIX, platform: "windows" } as const;

describe("沙箱名单路径校验（PRD 4.2）", () => {
  test("空地址", () => {
    expect(checkSandboxPath("   ", EMPTY_POSIX)).toEqual({ ok: false, violation: "empty" });
  });

  test("特殊字符与命令表达式按格式校验拒绝", () => {
    for (const value of [
      "C:\\a;b", "C:\\a|b", "C:\\a&b", "C:\\a`b", "C:\\a<b", "C:\\a>b",
      'C:\\a"b', "C:\\a'b", "C:\\a$(x)", "C:\\a${x}",
    ]) {
      expect(checkSandboxPath(value, EMPTY_WINDOWS)).toEqual({ ok: false, violation: "format" });
    }
  });

  test("合法路径中的括号与空格放行（PRD 只禁命令拼接符与表达式形态）", () => {
    expect(checkSandboxPath("D:\\目录 (备份)\\a.txt", EMPTY_WINDOWS)).toEqual({
      ok: true,
      path: "D:\\目录 (备份)\\a.txt",
    });
    expect(checkSandboxPath("/etc/conf.d/a(b)", EMPTY_POSIX)).toEqual({ ok: true, path: "/etc/conf.d/a(b)" });
  });

  test("通配符与跳转段按非法路径模式拒绝", () => {
    expect(checkSandboxPath("C:\\data\\*", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "pattern" });
    expect(checkSandboxPath("C:\\data\\?", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "pattern" });
    expect(checkSandboxPath("C:\\data\\..\\etc", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "pattern" });
    expect(checkSandboxPath("../etc", EMPTY_POSIX)).toEqual({ ok: false, violation: "pattern" });
    expect(checkSandboxPath("./a", EMPTY_POSIX)).toEqual({ ok: false, violation: "pattern" });
  });

  test("Windows：只收反斜杠写的盘符路径与主目录变量，正斜杠单独提示", () => {
    expect(checkSandboxPath("D:\\工作 目录\\a.txt", EMPTY_WINDOWS)).toEqual({
      ok: true,
      path: "D:\\工作 目录\\a.txt",
    });
    expect(checkSandboxPath("%USERPROFILE%\\Documents", EMPTY_WINDOWS)).toEqual({
      ok: true,
      path: "%USERPROFILE%\\Documents",
    });
    expect(checkSandboxPath("C:/Users/alice", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "separator" });
    expect(checkSandboxPath("/etc/hosts", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("relative\\path", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("~/.ssh", EMPTY_WINDOWS)).toEqual({ ok: false, violation: "format" });
  });

  test("Linux：只收正斜杠的绝对路径，反斜杠单独提示", () => {
    expect(checkSandboxPath("/home/user/数据", EMPTY_POSIX)).toEqual({ ok: true, path: "/home/user/数据" });
    expect(checkSandboxPath("/disk/60-test\\test2", EMPTY_POSIX)).toEqual({ ok: false, violation: "separator" });
    expect(checkSandboxPath("D:\\工作\\a.txt", EMPTY_POSIX)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("D:/工作/a.txt", EMPTY_POSIX)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("%USERPROFILE%\\Documents", EMPTY_POSIX)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("relative/path", EMPTY_POSIX)).toEqual({ ok: false, violation: "format" });
    expect(checkSandboxPath("~/.ssh", EMPTY_POSIX)).toEqual({ ok: false, violation: "format" });
  });

  test("重复：本名单与跨名单全量查重，Windows 忽略大小写与结尾分隔符", () => {
    const sameList = [{ path: "D:\\data\\a.txt", source: "user" as const }];
    const otherList = [{ path: "C:\\Users\\alice\\secrets", source: "builtin" as const }];
    expect(checkSandboxPath("d:\\DATA\\A.TXT\\", { sameList, otherList, kind: "blacklist", platform: "windows" })).toEqual({
      ok: false,
      violation: "duplicate",
      conflictList: "blacklist",
    });
    expect(checkSandboxPath("C:\\Users\\alice\\secrets", { sameList, otherList, kind: "blacklist", platform: "windows" })).toEqual({
      ok: false,
      violation: "duplicate",
      conflictList: "whitelist",
    });
    expect(
      checkSandboxPath("C:\\Users\\alice\\other", { sameList, otherList, kind: "blacklist", platform: "windows" }).ok,
    ).toBe(true);
  });

  test("同一路径的两种斜杠写法视为同一条目（历史条目仍按统一口径查重）", () => {
    // 收窄之后新录入写不出反斜杠版本，但改动前存进策略的条目还在，比较键必须认出它们。
    expect(
      checkSandboxPath("/disk/60-test/test2", {
        sameList: [{ path: "/disk/60-test\\test2", source: "user" }],
        otherList: [],
        kind: "whitelist",
        platform: "posix",
      }),
    ).toEqual({ ok: false, violation: "duplicate", conflictList: "whitelist" });
    expect(
      checkSandboxPath("C:\\Users\\alice\\legacy", {
        sameList: [{ path: "C:/Users/alice/legacy", source: "user" }],
        otherList: [],
        kind: "blacklist",
        platform: "windows",
      }),
    ).toEqual({ ok: false, violation: "duplicate", conflictList: "blacklist" });
    expect(
      checkSandboxPath("/disk/60-test\\test2", {
        sameList: [{ path: "/disk/60-test/test2", source: "user" }],
        otherList: [],
        kind: "whitelist",
        platform: "posix",
      }),
    ).toEqual({ ok: false, violation: "separator" });
  });

  test("用户条目计数只算自建", () => {
    expect(
      countSandboxUserEntries([{ path: "a", source: "user" }, { path: "b", source: "builtin" }, { path: "c" }]),
    ).toBe(1);
  });

  test("条目比对按顺序与来源", () => {
    expect(sameSandboxEntries([{ path: "a", source: "user" }], [{ path: "a", source: "user" }])).toBe(true);
    expect(sameSandboxEntries([{ path: "a" }], [{ path: "a", source: "user" }])).toBe(false);
    expect(sameSandboxEntries([{ path: "a" }, { path: "b" }], [{ path: "b" }, { path: "a" }])).toBe(false);
  });

  test("分操作处置的界面档位与 wire 值映射：读取允许走 pass，其余走 allow", () => {
    expect(toReadDispositionInput("allow")).toBe("pass");
    expect(toReadDispositionInput("ask")).toBe("approve");
    expect(toReadDispositionInput("deny")).toBe("deny");
    expect(toOtherDispositionInput("allow")).toBe("allow");
    expect(toOtherDispositionInput("ask")).toBe("approve");
    expect(toOtherDispositionInput("deny")).toBe("deny");
    expect(toReadDispositionOption("pass")).toBe("allow");
    expect(toReadDispositionOption("approve")).toBe("ask");
    expect(toReadDispositionOption("deny")).toBe("deny");
    expect(toReadDispositionOption("UNKNOWN")).toBe("unknown");
    expect(toOtherDispositionOption("allow")).toBe("allow");
    expect(toOtherDispositionOption("approve")).toBe("ask");
    expect(toOtherDispositionOption("deny")).toBe("deny");
    expect(toOtherDispositionOption("UNKNOWN")).toBe("unknown");
    expect(toBlacklistDispositionInput({ read: "allow", write: "ask", delete: "deny", other: "ask" })).toEqual({
      read: "pass", write: "approve", delete: "deny", other: "approve",
    });
    expect(toBlacklistDispositionInput({ read: "unknown", write: "ask", delete: "deny", other: "ask" })).toBeNull();
  });

  test("固定策略写入：三个固定字段 + 当前名单；分操作处置只在传入时携带", () => {
    const policy = {
      os: "WINDOWS" as const,
      controlMode: "UNKNOWN" as const,
      approvalTimeoutSeconds: "UNKNOWN" as const,
      approvalTimeoutDecision: "ALLOW" as const,
      blacklist: [{ path: "D:\\a", source: "builtin" as const }],
      whitelist: [],
    };
    expect(toSandboxPolicyInput(policy)).toEqual({
      controlMode: "ENFORCE",
      approvalTimeoutSeconds: 0,
      approvalTimeoutDecision: "DENY",
      blacklist: [{ path: "D:\\a", source: "builtin" }],
      whitelist: [],
    });
    expect(
      toSandboxPolicyInput(policy, { read: "pass", write: "approve", delete: "deny", other: "approve" }),
    ).toMatchObject({
      blacklistDispositions: { read: "pass", write: "approve", delete: "deny", other: "approve" },
    });
    expect(SANDBOX_POLICY_USER_LIMIT).toBe(200);
  });
});

describe("名单条目来源与可编辑性", () => {
  test("只有 user 来源可编辑：内置、服务端与缺省来源都保持只读", () => {
    expect(isSandboxUserEntry({ path: "D:/user", source: "user" })).toBe(true);
    expect(isSandboxUserEntry({ path: "D:/builtin", source: "builtin" })).toBe(false);
    expect(isSandboxUserEntry({ path: "D:/server", source: "server" })).toBe(false);
    expect(isSandboxUserEntry({ path: "D:/unknown" })).toBe(false);
  });
});

describe("黑白名单拒绝嵌套", () => {
  const HOME = "/home/alice";

  test("同一名单：新路径位于已有目录内", () => {
    expect(
      checkSandboxPath("/home/alice/data/report.txt", {
        sameList: [{ path: "/home/alice/data", source: "user" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "/home/alice/data",
      conflictList: "blacklist",
    });
  });

  test("同一名单：新路径包含已有条目", () => {
    expect(
      checkSandboxPath("/home/alice/data", {
        sameList: [{ path: "/home/alice/data/report.txt", source: "user" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_contains",
      conflictPath: "/home/alice/data/report.txt",
      conflictList: "blacklist",
    });
  });

  test("同前缀但不是父子目录、文件兄弟名不拦", () => {
    expect(
      checkSandboxPath("/home/alice/data2", {
        sameList: [{ path: "/home/alice/data" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }).ok,
    ).toBe(true);
    expect(
      checkSandboxPath("/home/alice/data.txt.bak", {
        sameList: [{ path: "/home/alice/data.txt" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }).ok,
    ).toBe(true);
  });

  test("跨名单同样拒绝嵌套，并指出对方名单", () => {
    expect(
      checkSandboxPath("/home/alice/data/a", {
        sameList: [],
        otherList: [{ path: "/home/alice/data", source: "server" }],
        kind: "blacklist",
        platform: "posix",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "/home/alice/data",
      conflictList: "whitelist",
    });
  });

  test("Windows 忽略大小写，两种斜杠写法按同一路径比较", () => {
    expect(
      checkSandboxPath("c:\\Users\\Alice\\Data\\file", {
        sameList: [{ path: "C:\\Users\\Alice\\Data" }],
        otherList: [],
        kind: "blacklist",
        platform: "windows",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "C:\\Users\\Alice\\Data",
      conflictList: "blacklist",
    });
    expect(
      checkSandboxPath("C:\\Users\\Alice\\Data", {
        sameList: [{ path: "c:\\users\\alice\\data\\file" }],
        otherList: [],
        kind: "blacklist",
        platform: "windows",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_contains",
      conflictPath: "c:\\users\\alice\\data\\file",
      conflictList: "blacklist",
    });
  });

  test("历史条目的反斜杠写法照样参与嵌套判定", () => {
    expect(
      checkSandboxPath("/disk/60-test/test2", {
        sameList: [{ path: "\\disk\\60-test", source: "user" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "\\disk\\60-test",
      conflictList: "blacklist",
    });
  });

  test("内置 ~ 条目按主目录展开后比较；未取到主目录时不误判", () => {
    const sameList = [{ path: "~/.ssh/", source: "builtin" as const }];
    expect(
      checkSandboxPath("/home/alice/.ssh/id_rsa", {
        sameList,
        otherList: [],
        kind: "blacklist",
        platform: "posix",
        homeDir: HOME,
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "~/.ssh/",
      conflictList: "blacklist",
    });
    expect(
      checkSandboxPath("/home/alice/.ssh/id_rsa", {
        sameList,
        otherList: [],
        kind: "blacklist",
        platform: "posix",
      }).ok,
    ).toBe(true);
  });

  test("~ 展开后与已有绝对路径相同按重复处理", () => {
    expect(
      checkSandboxPath("/home/alice/.ssh", {
        sameList: [{ path: "~/.ssh/", source: "builtin" }],
        otherList: [],
        kind: "blacklist",
        platform: "posix",
        homeDir: HOME,
      }),
    ).toEqual({ ok: false, violation: "duplicate", conflictList: "blacklist" });
  });

  test("%USERPROFILE% 按主目录展开后比较", () => {
    expect(
      checkSandboxPath("C:\\Users\\alice\\data\\file", {
        sameList: [{ path: "%USERPROFILE%\\data", source: "server" }],
        otherList: [],
        kind: "blacklist",
        platform: "windows",
        homeDir: "C:\\Users\\alice",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "%USERPROFILE%\\data",
      conflictList: "blacklist",
    });
  });

  test("其他环境变量根不展开，但同形路径仍比较嵌套", () => {
    expect(
      checkSandboxPath("%APPDATA%\\tool\\data\\file", {
        sameList: [{ path: "%APPDATA%\\tool\\data" }],
        otherList: [],
        kind: "blacklist",
        platform: "windows",
      }),
    ).toEqual({
      ok: false,
      violation: "nested_inside",
      conflictPath: "%APPDATA%\\tool\\data",
      conflictList: "blacklist",
    });
  });
});

describe("保存前扫描既有条目", () => {
  test("用户条目参与的嵌套会被找出；内置与内置之间不阻塞保存", () => {
    expect(
      findSandboxNestedPair({
        blacklist: [
          { path: "/home/alice/data", source: "user" },
          { path: "/home/alice/data/file", source: "user" },
        ],
        whitelist: [],
        platform: "posix",
      }),
    ).toEqual({
      first: { path: "/home/alice/data", source: "user" },
      firstList: "blacklist",
      second: { path: "/home/alice/data/file", source: "user" },
      secondList: "blacklist",
    });
    expect(
      findSandboxNestedPair({
        blacklist: [
          { path: "~/.ssh", source: "builtin" },
          { path: "~/.ssh/config", source: "builtin" },
        ],
        whitelist: [],
        platform: "posix",
        homeDir: "/home/alice",
      }),
    ).toBeNull();
    expect(
      findSandboxNestedPair({
        blacklist: [{ path: "~/.ssh", source: "builtin" }],
        whitelist: [{ path: "/home/alice/.ssh/id_rsa", source: "user" }],
        platform: "posix",
        homeDir: "/home/alice",
      }),
    ).toEqual({
      first: { path: "~/.ssh", source: "builtin" },
      firstList: "blacklist",
      second: { path: "/home/alice/.ssh/id_rsa", source: "user" },
      secondList: "whitelist",
    });
  });

  test("同一路径的两种斜杠写法在保存前被找出", () => {
    expect(
      findSandboxDuplicatePair({
        blacklist: [{ path: "/disk/60-test/test2", source: "user" }],
        whitelist: [{ path: "/disk/60-test\\test2", source: "user" }],
        platform: "posix",
      }),
    ).toEqual({
      first: { path: "/disk/60-test/test2", source: "user" },
      firstList: "blacklist",
      second: { path: "/disk/60-test\\test2", source: "user" },
      secondList: "whitelist",
    });
  });

  test("Windows 大小写与结尾分隔符不同也算重复", () => {
    expect(
      findSandboxDuplicatePair({
        blacklist: [{ path: "C:\\Data", source: "user" }],
        whitelist: [{ path: "c:/data/", source: "user" }],
        platform: "windows",
      }),
    ).toEqual({
      first: { path: "C:\\Data", source: "user" },
      firstList: "blacklist",
      second: { path: "c:/data/", source: "user" },
      secondList: "whitelist",
    });
  });

  test("内置与内置之间的重复不阻塞保存，内置与用户之间会拦", () => {
    expect(
      findSandboxDuplicatePair({
        blacklist: [{ path: "/etc/hosts", source: "builtin" }],
        whitelist: [{ path: "/etc/hosts", source: "server" }],
        platform: "posix",
      }),
    ).toBeNull();
    expect(
      findSandboxDuplicatePair({
        blacklist: [{ path: "/etc/hosts", source: "builtin" }],
        whitelist: [{ path: "/etc/hosts", source: "user" }],
        platform: "posix",
      }),
    ).toEqual({
      first: { path: "/etc/hosts", source: "builtin" },
      firstList: "blacklist",
      second: { path: "/etc/hosts", source: "user" },
      secondList: "whitelist",
    });
  });

  test("同前缀不是同一路径时不误判", () => {
    expect(
      findSandboxDuplicatePair({
        blacklist: [
          { path: "/home/alice/data", source: "user" },
          { path: "/home/alice/data2", source: "user" },
        ],
        whitelist: [],
        platform: "posix",
      }),
    ).toBeNull();
  });
});

describe("黑名单命中判定（自动结算的安全底线）", () => {
  const POSIX = { homeDir: "/home/tester", platform: "posix" } as const;

  test("目录条目覆盖其下所有路径，文件条目只按同一条路径", () => {
    const entries = [
      { path: "/ws/root/.ssh/", source: "user" as const },
      { path: "/ws/root/.npmrc", source: "user" as const },
    ];
    expect(sandboxBlacklistVerdict("/ws/root/.ssh", entries, POSIX)).toBe("hit");
    expect(sandboxBlacklistVerdict("/ws/root/.ssh/id_rsa", entries, POSIX)).toBe("hit");
    expect(sandboxBlacklistVerdict("/ws/root/.npmrc", entries, POSIX)).toBe("hit");
    expect(sandboxBlacklistVerdict("/ws/root/.npmrc.bak", entries, POSIX)).toBe("clear");
    expect(sandboxBlacklistVerdict("/ws/root/notes.txt", entries, POSIX)).toBe("clear");
  });

  test("内置条目的 ~ 按主目录展开；拿不到主目录时判为未知（不按放行处理）", () => {
    const entries = [{ path: "~/.git-credentials", source: "builtin" as const }];
    expect(sandboxBlacklistVerdict("/home/tester/.git-credentials", entries, POSIX)).toBe("hit");
    expect(sandboxBlacklistVerdict("/home/tester/.git-credentials", entries, { platform: "posix" })).toBe("unknown");
  });

  test("解析不了的环境变量根判为未知（不把不确定当放行）", () => {
    expect(
      sandboxBlacklistVerdict("/ws/root/a.txt", [{ path: "%APPDATA%\\x", source: "builtin" as const }], POSIX),
    ).toBe("unknown");
  });

  test("Windows 形态：反斜杠与大小写按同一条路径比较", () => {
    const entries = [{ path: "C:\\Users\\me\\.ssh\\", source: "user" as const }];
    const windows = { homeDir: "C:\\Users\\me", platform: "windows" as const };
    expect(sandboxBlacklistVerdict("c:/users/me/.ssh/id_rsa", entries, windows)).toBe("hit");
    expect(sandboxBlacklistVerdict("c:/users/me/notes.txt", entries, windows)).toBe("clear");
  });
});
