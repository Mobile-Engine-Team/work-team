import type { FileNode } from "@opencode-ai/sdk/v2/client";
import {
  LEGACY_OPENCODE_CONFIG_BASENAMES,
  MOBILEWORK_CONFIG_BASENAMES,
  MOBILEWORK_DIR_NAME,
  MOBILE_CODER_PROJECT_DIR_NAME,
  MOBILE_CODER_CONFIG_BASENAMES,
  MOBILEWORK_WORKSPACE_CONFIG_BASENAME,
} from "@openwork/mobilework-paths/constants";

export type ListWorkspaceDirectory = (path: string) => Promise<FileNode[]>;

const EXCLUDED_MENTION_DIRECTORIES = new Set([
  ".opencode",
  MOBILE_CODER_PROJECT_DIR_NAME,
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  ".vscode",
  ".idea",
  // MobileWork 工作区内部状态目录，不作为 @ 引用候选展示。
  ".mobilework-workspace",
]);

const EXCLUDED_MENTION_FILENAMES = new Set<string>([
  // Workspace session-directory map, written by the server's SessionSubdirStore.
  ".mobilework-sessions.json",
  ...MOBILEWORK_CONFIG_BASENAMES,
  ...MOBILE_CODER_CONFIG_BASENAMES,
  ...LEGACY_OPENCODE_CONFIG_BASENAMES,
  "openwork.json",
  "openwork.jsonc",
  ".env",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".editorconfig",
]);

function mentionPathSegments(path: string): string[] {
  return path.toLowerCase().split(/[\\/]/).filter(Boolean);
}

/** Shared by workspace results, current-session files and recent-file candidates. */
export function isWorkspaceMentionPath(path: string): boolean {
  const segments = mentionPathSegments(path);
  if (segments.some((segment) => EXCLUDED_MENTION_DIRECTORIES.has(segment))) return false;
  const name = segments.at(-1);
  if (segments.at(-2) === MOBILEWORK_DIR_NAME && name === MOBILEWORK_WORKSPACE_CONFIG_BASENAME) return false;
  return Boolean(name && !EXCLUDED_MENTION_FILENAMES.has(name) && !name.startsWith(".env."));
}

/**
 * Directory segments the workspace scan never descends into. opencode's
 * file.list derives `ignored` only from the workspace root .gitignore/.ignore,
 * so these must be excluded explicitly:
 * - VCS internals (`.git` can never be covered by .gitignore),
 * - `.mobilework/inbox|outbox` session state (current-session files are merged
 *   in separately; the scan must not surface other sessions' files),
 * - workspace/editor config and dependency folders.
 */
const SCAN_EXCLUDED_SEGMENTS = new Set([
  ...EXCLUDED_MENTION_DIRECTORIES,
  MOBILEWORK_DIR_NAME,
]);

/** Upper bound on directory listings per scan, so pathological trees (symlink cycles, huge repos) stay bounded. */
const MAX_SCAN_DIRECTORIES = 1000;

function isScanExcludedPath(path: string): boolean {
  return mentionPathSegments(path).some((segment) => SCAN_EXCLUDED_SEGMENTS.has(segment));
}

/** Recursively collect non-ignored workspace files, skipping SCAN_EXCLUDED_SEGMENTS directories. */
export async function collectWorkspaceMentionFiles(
  listDirectory: ListWorkspaceDirectory,
): Promise<string[]> {
  const files = new Set<string>();
  const visited = new Set<string>();
  const queue = ["."];

  while (queue.length > 0 && visited.size < MAX_SCAN_DIRECTORIES) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    let nodes: FileNode[];
    try {
      nodes = await listDirectory(current);
    } catch (error) {
      if (current === ".") throw error;
      continue;
    }

    for (const node of nodes) {
      if (node.ignored) continue;

      const path = node.path.replace(/\\/g, "/").replace(/\/+$/, "");
      if (!path) continue;
      if (isScanExcludedPath(path)) continue;

      if (node.type === "directory") {
        queue.push(path);
        continue;
      }

      if (!isWorkspaceMentionPath(path)) continue;
      files.add(path);
    }
  }

  return Array.from(files).sort((left, right) => left.localeCompare(right));
}
