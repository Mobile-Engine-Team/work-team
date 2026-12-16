import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listPortableFiles, planPortableFiles, writePortableFiles } from "./portable-files.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "openwork-portable-files-"));
  tempDirs.push(dir);
  await mkdir(join(dir, ".mobile-coder"), { recursive: true });
  await mkdir(join(dir, ".mobilework"), { recursive: true });
  return dir;
}

describe("portable files", () => {
  test("只导出新引擎目录的可共享资源", async () => {
    const workspaceRoot = await makeWorkspace();
    await mkdir(join(workspaceRoot, ".mobile-coder", "agents"), { recursive: true });
    await mkdir(join(workspaceRoot, ".mobile-coder", "plugins"), { recursive: true });
    await mkdir(join(workspaceRoot, ".mobile-coder", "tools"), { recursive: true });
    await mkdir(join(workspaceRoot, ".mobile-coder", "node_modules", "demo"), { recursive: true });
    await mkdir(join(workspaceRoot, ".mobile-coder", "skills", "demo"), { recursive: true });
    await mkdir(join(workspaceRoot, ".mobile-coder", "commands"), { recursive: true });

    await writeFile(join(workspaceRoot, ".mobile-coder", "agents", "openwork.md"), "# agent\n", "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "plugins", "router.json"), '{"enabled":true}\n', "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "tools", "database.ts"), "export default {};\n", "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "node_modules", "demo", "index.js"), "export default 1;\n", "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "skills", "demo", "SKILL.md"), "# skill\n", "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "commands", "demo.md"), "# command\n", "utf8");
    await writeFile(join(workspaceRoot, ".mobilework", "workspace.json"), '{"version":1}\n', "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", "opencode.db"), "sqlite-bytes", "utf8");
    await writeFile(join(workspaceRoot, ".mobile-coder", ".env"), "SECRET=value\n", "utf8");

    const files = await listPortableFiles(workspaceRoot);

    expect(files).toEqual([
      { path: ".mobile-coder/agents/openwork.md", content: "# agent\n" },
      { path: ".mobile-coder/plugins/router.json", content: '{"enabled":true}\n' },
      { path: ".mobile-coder/tools/database.ts", content: "export default {};\n" },
    ]);
  });

  test("plans and writes validated portable files", async () => {
    const workspaceRoot = await makeWorkspace();
    const planned = planPortableFiles(workspaceRoot, [
      { path: ".mobile-coder/agents/demo.md", content: "hello\n" },
      { path: ".mobile-coder/tools/demo.ts", content: "export default {};\n" },
    ]);

    expect(planned[0]?.absolutePath.endsWith("/.mobile-coder/agents/demo.md")).toBe(true);
    expect(planned[1]?.absolutePath.endsWith("/.mobile-coder/tools/demo.ts")).toBe(true);

    await writePortableFiles(workspaceRoot, [
      { path: ".mobile-coder/agents/demo.md", content: "hello\n" },
      { path: ".mobile-coder/tools/demo.ts", content: "export default {};\n" },
    ]);

    const contents = await readFile(join(workspaceRoot, ".mobile-coder", "agents", "demo.md"), "utf8");
    const toolContents = await readFile(join(workspaceRoot, ".mobile-coder", "tools", "demo.ts"), "utf8");
    expect(contents).toBe("hello\n");
    expect(toolContents).toBe("export default {};\n");
  });

  test("rejects non-allowlisted portable files and path traversal", async () => {
    const workspaceRoot = await makeWorkspace();

    expect(() =>
      planPortableFiles(workspaceRoot, [{ path: ".mobile-coder/.env", content: "SECRET=value" }]),
    ).toThrow(/not allowed/i);

    expect(() =>
      planPortableFiles(workspaceRoot, [{ path: ".mobile-coder/package.json", content: "{}" }]),
    ).toThrow(/not allowed/i);

    expect(() =>
      planPortableFiles(workspaceRoot, [{ path: ".mobilework/workspace.json", content: "{}" }]),
    ).toThrow(/not allowed/i);

    expect(() =>
      planPortableFiles(workspaceRoot, [{ path: "../outside.md", content: "oops" }]),
    ).toThrow(/invalid/i);

    expect(() =>
      planPortableFiles(workspaceRoot, [{ path: ".mobile-coder/node_modules/demo/index.js", content: "oops" }]),
    ).toThrow(/not allowed/i);
  });
});
