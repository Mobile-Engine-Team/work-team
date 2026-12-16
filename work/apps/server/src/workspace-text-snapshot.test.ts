import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaceTextSnapshot } from "./workspace-text-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(content = "中文原文") {
  const root = await mkdtemp(join(tmpdir(), "mobilework-preview-snapshot-"));
  roots.push(root);
  const path = join(root, "input.txt");
  await writeFile(path, content, "utf8");
  return path;
}

describe("workspace text snapshot", () => {
  test("returns matching bytes, content and version; an empty file is valid", async () => {
    const path = await fixture();
    const snapshot = await readWorkspaceTextSnapshot(path, 1024);
    expect(snapshot).toEqual({ content: "中文原文", encoding: "utf-8", bytes: 12, updatedAt: (await stat(path)).mtimeMs });
    await writeFile(path, "");
    expect((await readWorkspaceTextSnapshot(path, 1024)).content).toBe("");
  });

  test("rejects an in-place write during a read and closes the handle", async () => {
    const path = await fixture();
    let handle: FileHandle | undefined;
    const io = {
      stat,
      open: async () => {
        const file = await open(path, "r");
        handle = file;
        const originalRead = file.readFile.bind(file);
        Object.defineProperty(file, "readFile", { value: async () => {
          const content = await originalRead();
          await writeFile(path, "修改过程中的内容");
          return content;
        } });
        return file;
      },
    };
    await expect(readWorkspaceTextSnapshot(path, 1024, io)).rejects.toMatchObject({ status: 409, code: "file_changed_during_read" });
    expect(handle?.fd).toBe(-1);
    expect((await readWorkspaceTextSnapshot(path, 1024)).content).toBe("修改过程中的内容");
  });

  test("accepts the Windows Electron stat/fstat device-number difference", async () => {
    const path = await fixture();
    const io = { open, stat: async () => ({ ...await stat(path), dev: 0 }) };
    expect((await readWorkspaceTextSnapshot(path, 1024, io)).content).toBe("中文原文");
  });

  test("rejects a file replaced after the handle was read", async () => {
    const path = await fixture();
    const io = {
      open,
      stat: async () => {
        const temp = `${path}.new`;
        await writeFile(temp, "替换后的文件");
        await rename(temp, path);
        return stat(path);
      },
    };
    await expect(readWorkspaceTextSnapshot(path, 1024, io)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(path, "utf8")).toBe("替换后的文件");
  });

  test("keeps the size limit and releases oversized file handles", async () => {
    const path = await fixture();
    let handle: FileHandle | undefined;
    const io = { stat, open: async () => { handle = await open(path, "r"); return handle; } };
    await expect(readWorkspaceTextSnapshot(path, 1, io)).rejects.toMatchObject({ status: 413 });
    expect(handle?.fd).toBe(-1);
  });
});
