import { readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";

export type ResultFileSnapshotEntry = {
  size: number;
  mtimeMs: number;
};

export type ResultFileSnapshot = Map<string, ResultFileSnapshotEntry>;

const RESULT_FILE_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".doc",
  ".docx",
  ".rtf",
  ".csv",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".pdf",
  ".html",
  ".htm",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
]);

const EXCLUDED_DIRECTORIES = new Set([
  ".git",
  ".mobilework",
  "node_modules",
  "dist",
  "build",
  "cache",
  ".cache",
  "tmp",
  ".tmp",
  "temp",
]);

function isExcludedDirectory(name: string): boolean {
  return EXCLUDED_DIRECTORIES.has(name.toLowerCase());
}
export function isResultFilePath(path: string): boolean {
  const name = basename(path);
  const lower = name.toLowerCase();
  if (name.startsWith(".") || name.startsWith("~$")) return false;
  if (lower.endsWith("~") || lower.endsWith(".lock") || lower.endsWith(".tmp") || lower.endsWith(".temp")) {
    return false;
  }
  return RESULT_FILE_EXTENSIONS.has(extname(lower));
}

function workspaceRelativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

export async function captureResultFileSnapshot(worktree: string): Promise<ResultFileSnapshot> {
  const snapshot: ResultFileSnapshot = new Map();

  async function scan(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!isExcludedDirectory(entry.name)) await scan(path);
        continue;
      }
      if (!entry.isFile() || !isResultFilePath(entry.name)) continue;
      const info = await stat(path);
      snapshot.set(workspaceRelativePath(worktree, path), {
        size: info.size,
        mtimeMs: info.mtimeMs,
      });
    }
  }

  await scan(worktree);
  return snapshot;
}

export function diffResultFileSnapshots(
  before: ResultFileSnapshot,
  after: ResultFileSnapshot,
): string[] {
  const changed: string[] = [];
  for (const [path, current] of after) {
    const previous = before.get(path);
    if (!previous || previous.size !== current.size || previous.mtimeMs !== current.mtimeMs) {
      changed.push(path);
    }
  }
  return changed.sort((left, right) => left.localeCompare(right));
}
