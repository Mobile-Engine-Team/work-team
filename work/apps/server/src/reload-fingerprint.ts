import { serverEnvironment } from "./server-file-scope.js";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

import { MOBILE_CODER_CONFIG_BASENAMES, mobileCoderProjectDir, globalMobileworkConfigPath, mobileworkConfigCandidates, mobileworkGlobalAgentsDir, mobileworkSkillsDir } from "@openwork/mobilework-paths";

import type { ReloadReason } from "./types.js";
import { exists } from "./utils.js";

export const fingerprintedReloadReasons: ReloadReason[] = [
  "config",
  "agents",
  "commands",
  "plugins",
  "mcp",
];

/**
 * 目录遍历的跳过规则 —— watcher 与指纹共用这一份，禁止各写一份。
 *
 * 点目录不是技能（技能发现 `listSkillPackages` 同样跳过），也不是任何被指纹的
 * 资源；跳过它，安装临时目录与历史残件就既不进 hash 也不被 watch。`.git`
 * 由点规则覆盖。
 */
export function shouldSkipDir(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith(".")) return true;
  if (trimmed === "node_modules") return true;
  return false;
}

function shouldIgnoreFile(name: string): boolean {
  if (!name) return true;
  if (name === ".DS_Store" || name === "Thumbs.db") return true;
  if (name.startsWith(".") || name.endsWith("~") || name.endsWith(".tmp") || name.endsWith(".swp")) return true;
  return false;
}

async function addIfExists(files: Set<string>, path: string): Promise<void> {
  if (await exists(path)) {
    files.add(resolve(path));
  }
}

async function collectTreeFiles(
  files: Set<string>,
  rootDir: string,
  shouldInclude: (absPath: string) => boolean,
): Promise<void> {
  const resolvedRoot = resolve(rootDir);
  if (!(await exists(resolvedRoot))) return;

  const stack = [resolvedRoot];
  while (stack.length) {
    const dir = stack.pop();
    if (!dir) continue;

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const absPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!shouldSkipDir(entry.name)) stack.push(absPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (shouldIgnoreFile(entry.name)) continue;
      if (shouldInclude(absPath)) files.add(resolve(absPath));
    }
  }
}

async function collectFiles(workspaceRoot: string, reason: ReloadReason): Promise<string[]> {
  const root = resolve(workspaceRoot);
  const files = new Set<string>();

  if (reason === "config" || reason === "mcp") {
    await addIfExists(files, globalMobileworkConfigPath(dirname(mobileworkGlobalAgentsDir(undefined, serverEnvironment()))));
    for (const candidate of [...mobileworkConfigCandidates(root), ...MOBILE_CODER_CONFIG_BASENAMES.map(name => join(root, name))]) {
      await addIfExists(files, candidate);
    }
  }

  if (reason === "agents") {
    await addIfExists(files, join(root, "AGENTS.md"));
    const isAgentFile = (absPath: string) => /\.(md|json|jsonc)$/i.test(basename(absPath));
    await collectTreeFiles(files, join(mobileCoderProjectDir(root), "agents"), isAgentFile);
    await collectTreeFiles(files, join(mobileCoderProjectDir(root), "agent"), isAgentFile);
    await collectTreeFiles(files, mobileworkGlobalAgentsDir(undefined, serverEnvironment()), isAgentFile);
  }

  if (reason === "skills") {
    await collectTreeFiles(files, mobileworkSkillsDir(undefined, serverEnvironment()), () => true);
  }

  if (reason === "commands") {
    await collectTreeFiles(
      files,
      join(mobileCoderProjectDir(root), "commands"),
      (absPath) => /\.md$/i.test(basename(absPath)),
    );
  }

  if (reason === "plugins") {
    await collectTreeFiles(files, join(mobileCoderProjectDir(root), "plugins"), () => true);
  }

  return Array.from(files).sort((a, b) => a.localeCompare(b));
}

export async function computeReloadFingerprint(workspaceRoot: string, reason: ReloadReason): Promise<string> {
  const root = resolve(workspaceRoot);
  const fingerprintRoot = reason === "skills" ? resolve(mobileworkSkillsDir(undefined, serverEnvironment())) : root;
  const hash = createHash("sha256");
  hash.update(`reason:${reason}\0`);

  const files = await collectFiles(root, reason);
  for (const file of files) {
    let content: Buffer;
    try {
      content = await readFile(file);
    } catch {
      continue;
    }

    const relPath = relative(fingerprintRoot, file).split(/[\\/]+/).join("/");
    hash.update("file\0");
    hash.update(relPath);
    hash.update("\0");
    hash.update(String(content.length));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }

  return hash.digest("hex");
}
