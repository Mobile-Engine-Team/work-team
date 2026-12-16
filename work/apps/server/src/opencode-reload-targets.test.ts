import { describe, expect, test } from "bun:test";

import { resolveOpencodeReloadTargets } from "./opencode-reload-targets.js";

const touchAll = () => true;
const touchNone = () => false;

describe("resolveOpencodeReloadTargets", () => {
  test("returns the root first, then its touched session subdirectories", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/aaa", "/ws/bbb"],
      isTouched: touchAll,
    });

    expect(result.targets).toEqual(["/ws", "/ws/aaa", "/ws/bbb"]);
    expect(result.skipped).toEqual([]);
  });

  test("skips cold directories so a dispose never boots an instance to kill it", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/live", "/ws/cold"],
      isTouched: (dir) => dir !== "/ws/cold",
    });

    expect(result.targets).toEqual(["/ws", "/ws/live"]);
    expect(result.skipped).toEqual(["/ws/cold"]);
  });

  test("同一目录的不同拼写只释放一次（尾分隔符/大小写按目录身份归一）", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws/",
      sessionSubdirectories: ["/ws", "/ws/aaa/"],
      isTouched: touchAll,
    });

    // 值保持调用方原拼写（发给引擎的仍是它给的目录），只是不再重复出现。
    expect(result.targets).toEqual(["/ws/", "/ws/aaa/"]);
  });

  test("a fully cold workspace yields no targets at all", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/aaa"],
      isTouched: touchNone,
    });

    expect(result.targets).toEqual([]);
    expect(result.skipped).toEqual(["/ws", "/ws/aaa"]);
  });

  test("non-default workspaces keep the previous single-target behaviour", () => {
    expect(
      resolveOpencodeReloadTargets({
        rootDirectory: "/repo",
        sessionSubdirectories: [],
        isTouched: touchAll,
      }),
    ).toEqual({ targets: ["/repo"], skipped: [] });
  });

  test("collapses duplicates, including a subdir that repeats the root", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws", "/ws/aaa", "/ws/aaa"],
      isTouched: touchAll,
    });

    expect(result.targets).toEqual(["/ws", "/ws/aaa"]);
  });

  test("ignores blank candidates", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "/ws",
      sessionSubdirectories: ["", "   ", "/ws/aaa"],
      isTouched: touchAll,
    });

    expect(result.targets).toEqual(["/ws", "/ws/aaa"]);
    expect(result.skipped).toEqual([]);
  });

  test("treats an extended-length path as the same directory as its plain form", () => {
    const result = resolveOpencodeReloadTargets({
      rootDirectory: "C:\\ws",
      sessionSubdirectories: ["\\\\?\\C:\\ws"],
      isTouched: touchAll,
    });

    // Same directory in two spellings — dispose it once, not twice. 去重键是目录身份
    // （扩展前缀在任何平台都剥），因此这条不再只在 Windows 上成立。
    expect(result.targets).toEqual(["C:\\ws"]);
  });
});
