import { describe, expect, test } from "bun:test";

import {
  listWorkspaceActivityScanDirectories,
  mergeActivitySummaries,
  selectWorkspaceActivityScanDirectories,
} from "./workspace-activity-scan.js";

describe("listWorkspaceActivityScanDirectories", () => {
  const allTouched = () => true;

  test("包含 root 与各 touched session 子目录并去重", () => {
    expect(listWorkspaceActivityScanDirectories({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/aaa", "/ws/bbb", "/ws"],
      isTouched: allTouched,
    })).toEqual(["/ws", "/ws/aaa", "/ws/bbb"]);
  });

  test("非默认工作区仅 root", () => {
    expect(listWorkspaceActivityScanDirectories({
      rootDirectory: "/auto/task-1",
      sessionSubdirectories: [],
      isTouched: allTouched,
    })).toEqual(["/auto/task-1"]);
  });

  test("无 root 时返回空", () => {
    expect(listWorkspaceActivityScanDirectories({
      rootDirectory: null,
      sessionSubdirectories: ["/ws/aaa"],
      isTouched: allTouched,
    })).toEqual([]);
  });

  test("未 touched 的子目录被过滤（冷目录不扫，避免冷启 + markTouched 洗白）", () => {
    const touched = new Set(["/ws/bbb"]);
    expect(listWorkspaceActivityScanDirectories({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/aaa", "/ws/bbb", "/ws/ccc"],
      isTouched: (directory) => touched.has(directory),
    })).toEqual(["/ws", "/ws/bbb"]);
  });

  test("root 不受 isTouched 影响（全部冷时仍扫 root）", () => {
    expect(listWorkspaceActivityScanDirectories({
      rootDirectory: "/ws",
      sessionSubdirectories: ["/ws/aaa"],
      isTouched: () => false,
    })).toEqual(["/ws"]);
  });
});

describe("selectWorkspaceActivityScanDirectories", () => {
  const input = {
    rootDirectory: "/ws",
    sessionSubdirectories: ["/ws/aaa", "/ws/bbb"],
    isTouched: (directory: string) => directory.endsWith("/aaa"),
  };

  test("sidebar activity keeps the root and touched subdirectories", () => {
    expect(selectWorkspaceActivityScanDirectories({
      ...input,
      touchedOnly: false,
    })).toEqual(["/ws", "/ws/aaa"]);
  });

  test("reload preflight keeps only live directories", () => {
    expect(selectWorkspaceActivityScanDirectories({
      ...input,
      touchedOnly: true,
    })).toEqual(["/ws/aaa"]);
  });

  test("a cold workspace produces no preflight target", () => {
    expect(selectWorkspaceActivityScanDirectories({
      ...input,
      touchedOnly: true,
      isTouched: () => false,
    })).toEqual([]);
  });
});

describe("mergeActivitySummaries", () => {
  test("waiting 覆盖 busy", () => {
    expect(mergeActivitySummaries([
      { ses_1: "busy" },
      { ses_1: "waiting", ses_2: "busy" },
    ])).toEqual({ ses_1: "waiting", ses_2: "busy" });
  });

  test("空输入返回空表", () => {
    expect(mergeActivitySummaries([])).toEqual({});
  });
});
