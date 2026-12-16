import { describe, expect, test } from "bun:test";

import { buildWorkspaceContextSystemPrompt } from "./workspace-context-prompt";

describe("buildWorkspaceContextSystemPrompt", () => {
  test("没有工作区根时不注入", () => {
    expect(buildWorkspaceContextSystemPrompt("")).toBeNull();
    expect(buildWorkspaceContextSystemPrompt(undefined)).toBeNull();
    expect(buildWorkspaceContextSystemPrompt("   ")).toBeNull();
  });

  test("给出工作区根并说明相对路径以 Working directory 为基准", () => {
    const text = buildWorkspaceContextSystemPrompt("D:/test");
    expect(text).toContain("工作区根目录（界面上说的「工作空间目录」）：D:/test");
    expect(text).toContain("`Working directory`");
    expect(text).toContain("不是同一个目录");
    expect(text).toContain("不要仅凭当前目录里没有就断定文件不存在");
  });
});
