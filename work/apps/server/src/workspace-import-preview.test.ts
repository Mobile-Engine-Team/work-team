import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { mobileworkSkillsDir } from "@openwork/mobilework-paths";

import { auditLogPath } from "./audit.js";
import { buildCommandContent } from "./commands.js";
import { startServer } from "./server.js";
import { buildSkillContent } from "./skills.js";
import type { ServerConfig } from "./types.js";
import {
  buildWorkspaceImportPreview,
  publicWorkspaceImportPreview,
  summarizeWorkspaceImportApplied,
  summarizeWorkspaceImportPreview,
  workspaceImportPreviewReviewPaths,
} from "./workspace-import-preview.js";

const tempDirs: string[] = [];
const originalHome = process.env.HOME;
let tempHome: string;
let sharedSkillsDir: string;

beforeAll(async () => {
  tempHome = await mkdtemp(join(tmpdir(), "openwork-import-preview-home-"));
  process.env.HOME = tempHome;
  sharedSkillsDir = mobileworkSkillsDir(tempHome);
});

afterAll(async () => {
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  await rm(tempHome, { recursive: true, force: true });
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "openwork-import-preview-"));
  tempDirs.push(dir);
  await mkdir(join(dir, ".mobile-coder"), { recursive: true });
  return dir;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function makeServerConfig(workspace: string, dataDir: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "test-token",
    hostToken: "host-token",
    configPath: join(dataDir, "config.json"),
    corsOrigins: [],
    workspaces: [
      {
        id: "workspace",
        name: "workspace",
        path: workspace,
        preset: "default",
        workspaceType: "local",
      },
    ],
    authorizedRoots: [workspace],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  };
}

type TestHeaders = {
  Authorization: string;
  "Content-Type": string;
};

async function requestWorkspaceImportPreview(
  baseUrl: string,
  headers: TestHeaders,
  payload: Record<string, unknown>,
): Promise<{ fingerprint: string; summary: { create: number; update: number; delete: number; unchanged: number } }> {
  const response = await fetch(`${baseUrl}/workspace/workspace/import/preview`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  expect(response.status).toBe(200);
  return await response.json() as {
    fingerprint: string;
    summary: { create: number; update: number; delete: number; unchanged: number };
  };
}

async function requestWorkspaceImportWithPreview(
  baseUrl: string,
  headers: TestHeaders,
  payload: Record<string, unknown>,
): Promise<Response> {
  const preview = await requestWorkspaceImportPreview(baseUrl, headers, payload);
  return await fetch(`${baseUrl}/workspace/workspace/import`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...payload, previewFingerprint: preview.fingerprint }),
  });
}

async function silenceExpectedServerError<T>(run: () => Promise<T>): Promise<T> {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    if (args[0] === "[openwork-server] Unhandled error:") return;
    originalError(...args);
  };
  try {
    return await run();
  } finally {
    console.error = originalError;
  }
}

describe("workspace import preview", () => {
  test("summarizes workspace import changes without writing files", async () => {
    const workspace = await makeWorkspace();
    const existingSkillName = `existing-${randomUUID().replaceAll("-", "")}`;
    const newSkillName = `new-${randomUUID().replaceAll("-", "")}`;
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["old-plugin"] }\n', "utf8");
    await mkdir(join(workspace, ".mobile-coder", "skills", existingSkillName), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "skills", existingSkillName, "SKILL.md"), "old skill\n", "utf8");
    await mkdir(join(workspace, ".mobile-coder", "commands"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "commands", "old.md"), "old command\n", "utf8");
    await mkdir(join(workspace, ".mobile-coder", "tools"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "plugins"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "tools", "existing.ts"), "old tool\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "plugins", "removed.ts"), "removed plugin\n", "utf8");

    const preview = await buildWorkspaceImportPreview(workspace, {
      mode: { skills: "replace", commands: "replace", files: "replace" },
      opencode: {
        plugin: ["old-plugin", "new-plugin"],
      },
      openwork: {
        blueprint: {
          materialized: {
            sessions: { items: [{ templateId: "old", sessionId: "ses_123" }] },
          },
        },
      },
      skills: [
        {
          name: existingSkillName,
          description: "Demo skill",
          content: `---\nname: ${existingSkillName}\ndescription: Demo skill\n---\nupdated\n`,
        },
        {
          name: newSkillName,
          description: "New skill",
          content: `---\nname: ${newSkillName}\ndescription: New skill\n---\nbody\n`,
        },
      ],
      commands: [
        { content: "---\nname: old\ndescription: Old command\n---\nupdated command\n" },
        { name: "new-command", template: "run new command" },
      ],
      files: [
        { path: ".mobile-coder/tools/existing.ts", content: "new tool\n" },
        { path: ".mobile-coder/agents/new.md", content: "new agent\n" },
      ],
    });

    expect(preview.summary).toEqual({
      total: 9,
      create: 5,
      update: 3,
      replace: 0,
      delete: 1,
      unchanged: 0,
    });
    expect(preview.changes.map((change) => [change.kind, change.action, change.path])).toEqual([
      ["opencode", "update", ".mobile-coder/mobile-coder.jsonc"],
      ["openwork", "create", ".mobilework/workspace.json"],
      ["skill", "create", relative(workspace, join(sharedSkillsDir, existingSkillName, "SKILL.md")).replaceAll("\\", "/")],
      ["skill", "create", relative(workspace, join(sharedSkillsDir, newSkillName, "SKILL.md")).replaceAll("\\", "/")],
      ["command", "update", ".mobile-coder/commands/old.md"],
      ["command", "create", ".mobile-coder/commands/new-command.md"],
      ["file", "update", ".mobile-coder/tools/existing.ts"],
      ["file", "create", ".mobile-coder/agents/new.md"],
      ["file", "delete", ".mobile-coder/plugins/removed.ts"],
    ]);

    expect(await readFile(join(workspace, ".mobile-coder", "tools", "existing.ts"), "utf8")).toBe("old tool\n");
  });

  test("marks identical config as unchanged and excludes it from review paths", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["demo"] }\n', "utf8");

    const preview = await buildWorkspaceImportPreview(workspace, {
      opencode: { plugin: ["demo"] },
    });

    expect(preview.summary).toEqual({
      total: 1,
      create: 0,
      update: 0,
      replace: 0,
      delete: 0,
      unchanged: 1,
    });
    expect(preview.changes[0]?.action).toBe("unchanged");
    expect(workspaceImportPreviewReviewPaths(preview)).toEqual([]);
    expect(summarizeWorkspaceImportPreview(preview)).toBe("Import workspace config (no changes)");
  });

  test("marks identical skills and commands unchanged", async () => {
    const workspace = await makeWorkspace();
    const skillName = `preview-${randomUUID().replaceAll("-", "")}`;
    const skill = {
      name: skillName,
      description: "Demo skill",
      content: `---\nname: ${skillName}\ndescription: Demo skill\n---\nbody\n`,
    };
    const command = {
      name: "demo-command",
      description: "Demo command",
      template: "do the thing",
    };
    const skillContent = buildSkillContent(skill);
    const commandContent = buildCommandContent(command);
    await mkdir(join(workspace, ".mobile-coder", "commands"), { recursive: true });
    await mkdir(join(sharedSkillsDir, skillName), { recursive: true });
    await writeFile(join(sharedSkillsDir, skillName, "SKILL.md"), skillContent.content, "utf8");
    await writeFile(join(workspace, ".mobile-coder", "commands", "demo-command.md"), commandContent.content, "utf8");

    try {
      const preview = await buildWorkspaceImportPreview(workspace, {
        skills: [skill],
        commands: [command],
      });

      expect(preview.changes.map((change) => [change.kind, change.action, change.path])).toEqual([
        ["skill", "unchanged", relative(workspace, join(sharedSkillsDir, skillName, "SKILL.md")).replaceAll("\\", "/")],
        ["command", "unchanged", ".mobile-coder/commands/demo-command.md"],
      ]);
      expect(workspaceImportPreviewReviewPaths(preview)).toEqual([]);
      expect(publicWorkspaceImportPreview(preview).changes[0]).not.toHaveProperty("absolutePath");
      expect(publicWorkspaceImportPreview(preview).changes[0]).not.toHaveProperty("beforeDigest");
    } finally {
      await rm(join(sharedSkillsDir, skillName), { recursive: true, force: true });
    }
  });

  test("uses replace action for config replacement", async () => {
    const workspace = await makeWorkspace();
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["old"] }\n', "utf8");

    const preview = await buildWorkspaceImportPreview(workspace, {
      mode: { opencode: "replace" },
      opencode: { plugin: ["new"] },
    });

    expect(preview.changes[0]).toMatchObject({
      kind: "opencode",
      action: "replace",
      path: ".mobile-coder/mobile-coder.jsonc",
    });
    expect(summarizeWorkspaceImportPreview(preview)).toBe("Import workspace config (update 1)");
    expect(summarizeWorkspaceImportApplied(preview)).toBe("Imported workspace config (update 1)");
  });

  test("rejects unsafe portable file paths before import", async () => {
    const workspace = await makeWorkspace();

    await expect(
      buildWorkspaceImportPreview(workspace, {
        files: [{ path: ".mobile-coder/.env", content: "SECRET=value\n" }],
      }),
    ).rejects.toThrow(/Portable file path is not allowed/i);
  });

  test("replace preview treats empty sections as delete all", async () => {
    const workspace = await makeWorkspace();
    await mkdir(join(workspace, ".mobile-coder", "skills", "old-skill"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "commands"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "agents"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "skills", "old-skill", "SKILL.md"), "old skill\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "commands", "old-command.md"), "old command\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "agents", "old.md"), "old agent\n", "utf8");

    const preview = await buildWorkspaceImportPreview(workspace, {
      mode: { skills: "replace", commands: "replace", files: "replace" },
      skills: [],
      commands: [],
      files: [],
    });

    expect(preview.summary).toMatchObject({
      total: 2,
      delete: 2,
    });
    expect(preview.changes.map((change) => [change.kind, change.action, change.path])).toEqual([
      ["command", "delete", ".mobile-coder/commands/old-command.md"],
      ["file", "delete", ".mobile-coder/agents/old.md"],
    ]);
  });

  test("preview route returns public changes and no-op import does not audit", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["demo"] }\n', "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const body = JSON.stringify({ opencode: { plugin: ["demo"] } });

      const previewResponse = await fetch(`${baseUrl}/workspace/workspace/import/preview`, {
        method: "POST",
        headers,
        body,
      });
      expect(previewResponse.status).toBe(200);
      const preview = await previewResponse.json() as Record<string, unknown>;
      expect(typeof preview.fingerprint).toBe("string");
      expect((preview.changes as Array<Record<string, unknown>>)[0]).not.toHaveProperty("absolutePath");
      expect((preview.changes as Array<Record<string, unknown>>)[0]).not.toHaveProperty("beforeDigest");

      const importResponse = await fetch(`${baseUrl}/workspace/workspace/import`, {
        method: "POST",
        headers,
        body,
      });
      expect(importResponse.status).toBe(200);
      const imported = await importResponse.json() as Record<string, unknown>;
      expect(imported.preview).toEqual(preview);
      expect(await pathExists(auditLogPath("workspace"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("no-op import validates preview fingerprint shape", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["demo"] }\n', "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/workspace/workspace/import`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          opencode: { plugin: ["demo"] },
          previewFingerprint: 123,
        }),
      });

      expect(response.status).toBe(400);
      const body = await response.json() as { causeCode: string };
      expect(body.causeCode).toBe("invalid_workspace_import_preview_fingerprint");
      expect(await pathExists(auditLogPath("workspace"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("changed import requires a reviewed preview fingerprint", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/workspace/workspace/import`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          opencode: { plugin: ["demo"] },
        }),
      });

      expect(response.status).toBe(409);
      const body = await response.json() as {
        causeCode: string;
        preview: { fingerprint: string; summary: { create: number } };
      };
      expect(body.causeCode).toBe("workspace_import_preview_required");
      expect(typeof body.preview.fingerprint).toBe("string");
      expect(body.preview.summary.create).toBe(1);
      expect(await pathExists(join(workspace, ".mobile-coder", "mobile-coder.jsonc"))).toBe(false);
      expect(await pathExists(auditLogPath("workspace"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("import route writes changed items and records audit", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    const skillName = `import-${randomUUID().replaceAll("-", "")}`;

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const response = await requestWorkspaceImportWithPreview(baseUrl, headers, {
        opencode: { plugin: ["demo"] },
        skills: [
          {
            name: skillName,
            description: "Demo skill",
            content: "Use this skill for demo work.",
          },
        ],
        files: [{ path: ".mobile-coder/agents/demo.md", content: "Demo agent\n" }],
      });

      expect(response.status).toBe(200);
      const body = await response.json() as { preview: { summary: { create: number } } };
      expect(body.preview.summary.create).toBe(3);
      expect(await readFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), "utf8")).toContain('"plugin"');
      expect(await readFile(join(sharedSkillsDir, skillName, "SKILL.md"), "utf8")).toContain("Demo skill");
      expect(await readFile(join(workspace, ".mobile-coder", "agents", "demo.md"), "utf8")).toBe("Demo agent\n");
      expect(await readFile(auditLogPath("workspace"), "utf8")).toContain("Imported workspace config");
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, skillName), { recursive: true, force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("replace import route removes extra commands and portable files without deleting workspace skills", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);

    const keepSkillName = `keep-${randomUUID().replaceAll("-", "")}`;
    const removeSkillName = `remove-${randomUUID().replaceAll("-", "")}`;
    const keepSkill = {
      name: keepSkillName,
      description: "Keep skill",
      content: "Use this skill for stable setup.",
    };
    const keepCommand = {
      name: "keep-command",
      description: "Keep command",
      template: "run stable setup",
    };
    const keepSkillContent = buildSkillContent(keepSkill).content;
    const keepCommandContent = buildCommandContent(keepCommand).content;

    await mkdir(join(workspace, ".mobile-coder", "skills", keepSkillName), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "skills", removeSkillName), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "commands"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "tools"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "skills", keepSkillName, "SKILL.md"), keepSkillContent, "utf8");
    await writeFile(join(workspace, ".mobile-coder", "skills", removeSkillName, "SKILL.md"), "legacy skill\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "commands", "keep-command.md"), keepCommandContent, "utf8");
    await writeFile(join(workspace, ".mobile-coder", "commands", "remove-me.md"), "legacy command\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "tools", "shared.ts"), "shared tool\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "tools", "remove-me.ts"), "legacy tool\n", "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const response = await requestWorkspaceImportWithPreview(baseUrl, headers, {
        mode: { skills: "replace", commands: "replace", files: "replace" },
        skills: [keepSkill],
        commands: [keepCommand],
        files: [{ path: ".mobile-coder/tools/shared.ts", content: "shared tool\n" }],
      });

      expect(response.status).toBe(200);
      const body = await response.json() as {
        preview: { summary: { delete: number; unchanged: number } };
      };
      expect(body.preview.summary.delete).toBe(2);
      expect(body.preview.summary.unchanged).toBe(2);
      expect(await pathExists(join(workspace, ".mobile-coder", "skills", removeSkillName))).toBe(true);
      expect(await pathExists(join(workspace, ".mobile-coder", "commands", "remove-me.md"))).toBe(false);
      expect(await pathExists(join(workspace, ".mobile-coder", "tools", "remove-me.ts"))).toBe(false);
      expect(await readFile(join(workspace, ".mobile-coder", "skills", keepSkillName, "SKILL.md"), "utf8")).toBe(keepSkillContent);
      expect(await readFile(join(sharedSkillsDir, keepSkillName, "SKILL.md"), "utf8")).toBe(keepSkillContent);
      expect(await readFile(join(workspace, ".mobile-coder", "commands", "keep-command.md"), "utf8")).toBe(keepCommandContent);
      expect(await readFile(join(workspace, ".mobile-coder", "tools", "shared.ts"), "utf8")).toBe("shared tool\n");
      expect(await readFile(auditLogPath("workspace"), "utf8")).toContain("Imported workspace config (add 1, remove 2)");
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, keepSkillName), { recursive: true, force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("replace import route honors empty sections", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);

    await mkdir(join(workspace, ".mobile-coder", "skills", "old-skill"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "commands"), { recursive: true });
    await mkdir(join(workspace, ".mobile-coder", "agents"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "skills", "old-skill", "SKILL.md"), "old skill\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "commands", "old-command.md"), "old command\n", "utf8");
    await writeFile(join(workspace, ".mobile-coder", "agents", "old.md"), "old agent\n", "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const response = await requestWorkspaceImportWithPreview(baseUrl, headers, {
        mode: { skills: "replace", commands: "replace", files: "replace" },
        skills: [],
        commands: [],
        files: [],
      });

      expect(response.status).toBe(200);
      const body = await response.json() as {
        preview: { summary: { delete: number } };
      };
      expect(body.preview.summary.delete).toBe(2);
      expect(await pathExists(join(workspace, ".mobile-coder", "skills", "old-skill"))).toBe(true);
      expect(await pathExists(join(workspace, ".mobile-coder", "commands", "old-command.md"))).toBe(false);
      expect(await pathExists(join(workspace, ".mobile-coder", "agents", "old.md"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("import route rejects a stale reviewed preview", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["old"] }\n', "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const payload = { opencode: { plugin: ["new"] } };

      const previewResponse = await fetch(`${baseUrl}/workspace/workspace/import/preview`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      expect(previewResponse.status).toBe(200);
      const preview = await previewResponse.json() as { fingerprint: string };

      await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["changed-after-preview"] }\n', "utf8");

      const importResponse = await fetch(`${baseUrl}/workspace/workspace/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, previewFingerprint: preview.fingerprint }),
      });
      expect(importResponse.status).toBe(409);
      const rejected = await importResponse.json() as {
        causeCode: string;
        preview: { fingerprint: string };
      };
      expect(rejected.causeCode).toBe("workspace_import_preview_stale");
      expect(rejected.preview.fingerprint).not.toBe(preview.fingerprint);
      expect(await readFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), "utf8")).toContain("changed-after-preview");
      expect(await pathExists(auditLogPath("workspace"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("import route revalidates the preview before writing", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["old"] }\n', "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const serverConfig = makeServerConfig(workspace, dataDir);
    const server = await startServer(serverConfig) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const payload = { opencode: { plugin: ["new"] } };
      const preview = await requestWorkspaceImportPreview(baseUrl, headers, payload);

      await writeFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), '{ "plugin": ["changed-before-import"] }\n', "utf8");
      const importResponse = await fetch(`${baseUrl}/workspace/workspace/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, previewFingerprint: preview.fingerprint }),
      });
      expect(importResponse.status).toBe(409);
      const rejected = await importResponse.json() as {
        causeCode: string;
        preview: { fingerprint: string };
      };
      expect(rejected.causeCode).toBe("workspace_import_preview_stale");
      expect(rejected.preview.fingerprint).not.toBe(preview.fingerprint);
      expect(await readFile(join(workspace, ".mobile-coder", "mobile-coder.jsonc"), "utf8")).toContain("changed-before-import");
      expect(await pathExists(auditLogPath("workspace"))).toBe(false);
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("import route validates preview fingerprint shape", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/workspace/workspace/import`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          opencode: { plugin: ["demo"] },
          previewFingerprint: 123,
        }),
      });

      expect(response.status).toBe(400);
      const body = await response.json() as { causeCode: string };
      expect(body.causeCode).toBe("invalid_workspace_import_preview_fingerprint");
    } finally {
      server.stop(true);
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("replace import keeps existing items when an incoming write fails", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    const blockedSkillName = `blocked-${randomUUID().replaceAll("-", "")}`;

    await mkdir(join(workspace, ".mobile-coder", "skills", "old"), { recursive: true });
    await writeFile(join(workspace, ".mobile-coder", "skills", "old", "SKILL.md"), "old skill\n", "utf8");
    await mkdir(sharedSkillsDir, { recursive: true });
    await writeFile(join(sharedSkillsDir, blockedSkillName), "blocks new skill directory\n", "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const headers = {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      };
      const response = await silenceExpectedServerError(() =>
        requestWorkspaceImportWithPreview(baseUrl, headers, {
          mode: { skills: "replace" },
          skills: [
            {
              name: blockedSkillName,
              description: "New skill",
              content: "new skill\n",
            },
          ],
        }),
      );

      expect(response.ok).toBe(false);
      expect(response.status).toBe(500);
      expect(await readFile(join(workspace, ".mobile-coder", "skills", "old", "SKILL.md"), "utf8")).toBe("old skill\n");
      expect(await readFile(join(sharedSkillsDir, blockedSkillName), "utf8")).toBe(
        "blocks new skill directory\n",
      );
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, blockedSkillName), { force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("imports named archive skills into the shared user directory with approved overwrite", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    const skillName = `archive-${randomUUID().replaceAll("-", "")}`;
    const sharedSkillPath = join(sharedSkillsDir, skillName, "SKILL.md");
    await mkdir(join(sharedSkillsDir, skillName), { recursive: true });
    await writeFile(sharedSkillPath, `---\nname: ${skillName}\ndescription: Old archive skill\n---\nold body\n`, "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await requestWorkspaceImportWithPreview(
        `http://127.0.0.1:${server.port}`,
        { Authorization: "Bearer test-token", "Content-Type": "application/json" },
        {
          skills: [{ name: skillName, description: "Archive skill", content: "archive body\n" }],
        },
      );

      expect(response.status).toBe(200);
      await expect(readFile(sharedSkillPath, "utf8")).resolves.toContain("Archive skill");
      await expect(readFile(sharedSkillPath, "utf8")).resolves.not.toContain("old body");
      expect(await pathExists(join(workspace, ".mobile-coder", "skills", skillName, "SKILL.md"))).toBe(false);
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, skillName), { recursive: true, force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("replace archive import never deletes an unmentioned shared skill", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    const skillName = `preserve-${randomUUID().replaceAll("-", "")}`;
    const sharedSkillPath = join(sharedSkillsDir, skillName, "SKILL.md");
    await mkdir(join(sharedSkillsDir, skillName), { recursive: true });
    await writeFile(sharedSkillPath, `---\nname: ${skillName}\ndescription: Preserve me\n---\nbody\n`, "utf8");

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await requestWorkspaceImportWithPreview(
        `http://127.0.0.1:${server.port}`,
        { Authorization: "Bearer test-token", "Content-Type": "application/json" },
        { mode: { skills: "replace" }, skills: [] },
      );

      expect(response.status).toBe(200);
      await expect(readFile(sharedSkillPath, "utf8")).resolves.toContain("Preserve me");
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, skillName), { recursive: true, force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });

  test("workspace export includes only workspace-local skills", async () => {
    const workspace = await makeWorkspace();
    const dataDir = await mkdtemp(join(tmpdir(), "openwork-import-preview-data-"));
    tempDirs.push(dataDir);
    const localSkillName = `local-${randomUUID().replaceAll("-", "")}`;
    const sharedSkillName = `global-${randomUUID().replaceAll("-", "")}`;
    await mkdir(join(workspace, ".mobile-coder", "skills", localSkillName), { recursive: true });
    await writeFile(
      join(workspace, ".mobile-coder", "skills", localSkillName, "SKILL.md"),
      `---\nname: ${localSkillName}\ndescription: Local export\n---\nlocal\n`,
      "utf8",
    );
    await mkdir(join(sharedSkillsDir, sharedSkillName), { recursive: true });
    await writeFile(
      join(sharedSkillsDir, sharedSkillName, "SKILL.md"),
      `---\nname: ${sharedSkillName}\ndescription: Global export\n---\nglobal\n`,
      "utf8",
    );

    const originalDataDir = process.env.MOBILEWORK_DATA_DIR;
    process.env.MOBILEWORK_DATA_DIR = dataDir;
    const server = await startServer(makeServerConfig(workspace, dataDir)) as {
      port: number;
      stop: (force?: boolean) => void;
    };
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/workspace/workspace/export`, {
        headers: { Authorization: "Bearer test-token" },
      });

      expect(response.status).toBe(200);
      const payload = JSON.stringify(await response.json());
      expect(payload).toContain(localSkillName);
      expect(payload).not.toContain(sharedSkillName);
    } finally {
      server.stop(true);
      await rm(join(sharedSkillsDir, sharedSkillName), { recursive: true, force: true });
      if (originalDataDir === undefined) {
        delete process.env.MOBILEWORK_DATA_DIR;
      } else {
        process.env.MOBILEWORK_DATA_DIR = originalDataDir;
      }
    }
  });
});
