import { describe, expect, test } from "bun:test";

import type { FileNode } from "@opencode-ai/sdk/v2/client";

import { collectWorkspaceMentionFiles, isWorkspaceMentionPath } from "../src/react-app/domains/session/workspace-mention-files";

function file(path: string, ignored = false): FileNode {
  const normalized = path.replace(/\\/g, "/");
  return {
    name: normalized.split("/").pop() ?? normalized,
    path,
    absolute: `C:/workspace/${normalized}`,
    type: "file",
    ignored,
  };
}

function directory(path: string, ignored = false): FileNode {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return {
    name: normalized.split("/").pop() ?? normalized,
    path,
    absolute: `C:/workspace/${normalized}`,
    type: "directory",
    ignored,
  };
}

describe("isWorkspaceMentionPath", () => {
  test.each([
    ".mobilework-sessions.json",
    "task/.mobilework-sessions.json",
    "C:\\workspace\\task\\.MOBILEWORK-SESSIONS.JSON",
    "mobilework.json",
    "task/mobilework.jsonc",
    "opencode.json",
    "C:/workspace/task/OPENCODE.JSONC",
    "openwork.json",
    "task/openwork.jsonc",
    ".env",
    "task/.env.production",
    ".npmrc",
    ".yarnrc",
    ".yarnrc.yml",
    ".gitignore",
    ".gitattributes",
    ".gitmodules",
    ".editorconfig",
    ".mobilework/inbox/ses_1/.env.local",
    ".mobilework/outbox/ses_1/opencode.jsonc",
  ])("excludes configuration file %s from any candidate source", (path) => {
    expect(isWorkspaceMentionPath(path)).toBe(false);
  });

  test.each([
    ".opencode/agents/reviewer.md",
    ".mobile-coder/agents/reviewer.md",
    ".mobile-coder/mobile-coder.jsonc",
    ".mobilework/workspace.json",
    "C:\\workspace\\.GIT\\HEAD",
    "task/.svn/entries",
    "task/.hg/store/data",
    "node_modules/pkg/index.js",
    "task/.vscode/settings.json",
    "C:/workspace/.IDEA/workspace.xml",
    "C:\\workspace\\.MOBILEWORK-WORKSPACE\\state.json",
  ])("excludes internal directory file %s", (path) => {
    expect(isWorkspaceMentionPath(path)).toBe(false);
  });

  test.each([
    "data.json",
    "workspace.json",
    "workspace.json/report.md",
    "task/config.json",
    "task/config.yaml",
    "package.json",
    "pyproject.toml",
    "AGENTS.md",
    "任务/配置说明.md",
    ".hidden/keep.txt",
    "task/.environment",
    "report22.md",
    "opencode.json.bak",
    "C:\\workspace\\task\\.mobilework\\inbox\\ses_1\\report.pdf",
    ".mobilework/outbox/ses_1/result.xlsx",
    ".mobilework/outbox/ses_1/data.json",
  ])("keeps business file or current-session attachment %s", (path) => {
    expect(isWorkspaceMentionPath(path)).toBe(true);
  });
});

describe("collectWorkspaceMentionFiles", () => {
  test("recursively returns normalized non-ignored files except internal directories", async () => {
    const nodesByPath = new Map<string, FileNode[]>([
      [".", [
        file("README.md"),
        directory("src/"),
        directory(".opencode/"),
        directory(".git/"),
        directory(".mobilework/"),
        directory(".mobilework-workspace/"),
        directory("node_modules/"),
        directory(".hidden/"),
        directory("dist/", true),
      ]],
      ["src", [file("src\\app.ts"), directory("src/nested/")]],
      ["src/nested", [file("src/nested/data.json"), file("src/nested/ignored.txt", true)]],
      [".opencode", [file(".opencode/openwork.json")]],
      [".git", [file(".git/HEAD"), directory(".git/objects/")]],
      [".git/objects", [file(".git/objects/pack1")]],
      [".mobilework", [file(".mobilework/outbox/ses_1/report.xlsx")]],
      [".mobilework-workspace", [file(".mobilework-workspace/state.json"), directory(".mobilework-workspace/cache/")]],
      [".mobilework-workspace/cache", [file(".mobilework-workspace/cache/blob.bin")]],
      ["node_modules", [file("node_modules/pkg/index.js")]],
      ["dist", [file("dist/bundle.js")]],
      [".hidden", [file(".hidden/keep.txt")]],
    ]);

    const result = await collectWorkspaceMentionFiles(
      async (path) => nodesByPath.get(path) ?? [],
    );

    expect(result).toContain(".hidden/keep.txt");
    expect(result).toContain("README.md");
    expect(result).toContain("src/app.ts");
    expect(result).toContain("src/nested/data.json");
    expect(result).not.toContain("src/nested/ignored.txt");
    expect(result).not.toContain(".opencode/openwork.json");
    expect(result).not.toContain(".git/HEAD");
    expect(result).not.toContain(".git/objects/pack1");
    expect(result).not.toContain(".mobilework/outbox/ses_1/report.xlsx");
    expect(result).not.toContain(".mobilework-workspace/state.json");
    expect(result).not.toContain(".mobilework-workspace/cache/blob.bin");
    expect(result).not.toContain("node_modules/pkg/index.js");
    expect(result).not.toContain("dist/bundle.js");
    expect(result).toHaveLength(4);
  });

  test("skips unreadable directories and continues scanning", async () => {
    const result = await collectWorkspaceMentionFiles(async (path) => {
      if (path === ".") return [file("ok.txt"), directory("blocked/")];
      throw new Error("permission denied");
    });

    expect(result).toEqual(["ok.txt"]);
  });

  test("filters root and nested configuration files without traversing internal directories", async () => {
    const visited: string[] = [];
    const nodesByPath = new Map<string, FileNode[]>([
      [".", [
        file(".mobilework-sessions.json"),
        file("mobilework.jsonc"),
        file(".env"),
        file(".npmrc"),
        file("package.json"),
        directory("task/"),
        directory(".vscode/"),
        directory(".IDEA/"),
        directory(".mobilework/"),
      ]],
      ["task", [
        file("task\\.MOBILEWORK-SESSIONS.JSON"),
        file("task\\OPENCODE.JSONC"),
        file("task/.env.local"),
        file("task/.gitignore"),
        file("task/config.json"),
        file("task/data.json"),
        file("task/report22.md"),
      ]],
    ]);

    const result = await collectWorkspaceMentionFiles(async (path) => {
      visited.push(path);
      return nodesByPath.get(path) ?? [];
    });

    expect(visited).toEqual([".", "task"]);
    expect(result).toEqual(["package.json", "task/config.json", "task/data.json", "task/report22.md"]);
  });
});
