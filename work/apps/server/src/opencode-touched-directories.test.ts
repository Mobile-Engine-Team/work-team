import { afterEach, describe, expect, test } from "bun:test";

import {
  hasOpencodeDirectoryBeenTouched,
  markOpencodeDirectoryTouched,
  resetTouchedOpencodeDirectories,
  unmarkOpencodeDirectory,
} from "./opencode-touched-directories.js";
import { directoryComparisonIsCaseSensitive } from "@openwork/mobilework-paths/directory-identity";

afterEach(() => {
  resetTouchedOpencodeDirectories();
});

describe("opencode touched directories", () => {
  test("a directory is untouched until marked", () => {
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-a")).toBe(false);
    markOpencodeDirectoryTouched("/tmp/ws-a");
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-a")).toBe(true);
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-b")).toBe(false);
  });

  test("null/empty directories are never tracked", () => {
    markOpencodeDirectoryTouched(null);
    markOpencodeDirectoryTouched(undefined);
    markOpencodeDirectoryTouched("   ");
    expect(hasOpencodeDirectoryBeenTouched(null)).toBe(false);
    expect(hasOpencodeDirectoryBeenTouched("")).toBe(false);
  });

  test("同一目录的不同拼写是同一条（尾分隔符；不区分大小写的平台上还有大小写）", () => {
    markOpencodeDirectoryTouched("/tmp/ws-a/");
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-a")).toBe(true);
    // unmark 也要用同一口径，否则 reload 后残留标记会把刚销毁的实例重新拉起。
    unmarkOpencodeDirectory("/tmp/ws-a");
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-a/")).toBe(false);

    if (!directoryComparisonIsCaseSensitive()) {
      markOpencodeDirectoryTouched("/tmp/WS-B");
      expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-b")).toBe(true);
    }
  });

  test("reset clears every touched directory (engine restart)", () => {
    markOpencodeDirectoryTouched("/tmp/ws-a");
    markOpencodeDirectoryTouched("/tmp/ws-b");
    resetTouchedOpencodeDirectories();
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-a")).toBe(false);
    expect(hasOpencodeDirectoryBeenTouched("/tmp/ws-b")).toBe(false);
  });
});
