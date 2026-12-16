import { open, readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { mobileworkSkillsDir } from "@openwork/mobilework-paths";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { normalizeSkillAuthContract } from "@openwork/types/skill-auth-contract";
import { parse } from "yaml";
import { MobileworkAuthError } from "./errors";

const MAX_SKILL_DOCUMENT_LENGTH = 1_000_000;

export interface SkillAuthDeclaration {
  authSkillId: string;
  skillName: string;
  requiredAll: readonly string[];
  requiredAny: readonly (readonly string[])[];
  optional: readonly string[];
  /** Canonical union retained for callers that consume legacy flat declarations. */
  requiresEnv: readonly string[];
  exchangeVariables: readonly string[];
  endpointVariables: readonly string[];
  source: "mobilework" | "mobileclaw" | "openclaw";
  filePath: string;
}

export interface SkillDeclarationSearch {
  skillId: string;
  env?: NodeJS.ProcessEnv;
  roots?: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? Reflect.get(value, key) : undefined;
}

function stringField(value: unknown, key: string): string {
  const candidate = field(value, key);
  return typeof candidate === "string" ? candidate.trim() : "";
}

function parseFrontmatter(content: string): unknown {
  if (content.length > MAX_SKILL_DOCUMENT_LENGTH) throw invalidDeclaration();
  const match = content.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return undefined;
  const raw = match[1] ?? "";
  return parse(raw);
}

function invalidDeclaration(): MobileworkAuthError {
  return new MobileworkAuthError("SKILL_AUTH_DECLARATION_INVALID", "Skill 环境变量声明无法读取、格式无效或超过大小限制");
}

function exchangeVariables(block: unknown): string[] {
  const exchanges = field(field(block, "auth"), "exchanges");
  if (!Array.isArray(exchanges)) return [];
  const result: string[] = [];
  for (const exchange of exchanges) {
    const name = stringField(exchange, "inject");
    if (name && !result.includes(name)) result.push(name);
  }
  return result;
}

function endpointVariables(block: unknown): string[] {
  const endpoints = field(field(block, "auth"), "endpoints");
  return isRecord(endpoints) ? Object.keys(endpoints) : [];
}

export function parseSkillAuthDeclaration(
  content: string,
  filePath: string,
): SkillAuthDeclaration | null {
  let frontmatter: unknown;
  try {
    frontmatter = parseFrontmatter(content);
  } catch {
    throw invalidDeclaration();
  }
  if (!isRecord(frontmatter)) return null;

  const contract = normalizeSkillAuthContract(frontmatter, { directoryName: basename(dirname(filePath)) });
  if (!contract?.authSkillId) return null;
  const block = field(field(frontmatter, "metadata"), contract.source);

  return {
    authSkillId: contract.authSkillId,
    skillName: contract.skillName,
    requiredAll: contract.requiredAll,
    requiredAny: contract.requiredAny,
    optional: contract.optional,
    requiresEnv: contract.declaredEnv,
    exchangeVariables: exchangeVariables(block),
    endpointVariables: endpointVariables(block),
    source: contract.source,
    filePath,
  };
}

export function resolveSkillDeclarationRoots(search: Omit<SkillDeclarationSearch, "skillId">): string[] {
  if (search.roots) {
    const roots: string[] = [];
    const seen = new Set<string>();
    for (const value of search.roots) {
      const identity = directoryComparisonKey(resolve(value));
      if (seen.has(identity)) continue;
      seen.add(identity);
      roots.push(resolve(value));
    }
    return roots;
  }

  // Resolve legacy defaults from the installed pool, independent of account
  // catalog freshness. Workspace files must not shadow installed defaults.
  const env = search.env ?? process.env;
  return [resolve(mobileworkSkillsDir(undefined, env))];
}

async function childDirectories(root: string): Promise<Dirent[]> {
  try {
    return (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  } catch (error) {
    if (field(error, "code") === "ENOENT") return [];
    throw invalidDeclaration();
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function readSkillDocument(filePath: string): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, "r");
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > MAX_SKILL_DOCUMENT_LENGTH) throw invalidDeclaration();

    // Read through the already-open handle with a hard upper bound. The extra
    // byte detects a file that grows between stat and read without allocating
    // based on attacker-controlled post-stat size.
    const buffer = Buffer.alloc(Math.max(1, metadata.size + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > metadata.size) throw invalidDeclaration();
    return buffer.subarray(0, offset).toString("utf8");
  } catch (error) {
    if (field(error, "code") === "ENOENT") return null;
    throw invalidDeclaration();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function skillFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await childDirectories(root)) {
    const direct = join(root, entry.name, "SKILL.md");
    if (await isRegularFile(direct)) {
      files.push(direct);
      continue;
    }
    // A first-level directory may be a domain grouping rather than a skill.
    const domainRoot = join(root, entry.name);
    for (const nested of await childDirectories(domainRoot)) {
      files.push(join(domainRoot, nested.name, "SKILL.md"));
    }
  }
  return files;
}

export async function findSkillAuthDeclaration(
  search: SkillDeclarationSearch,
): Promise<SkillAuthDeclaration | null> {
  let match: SkillAuthDeclaration | null = null;
  for (const root of resolveSkillDeclarationRoots(search)) {
    for (const filePath of await skillFiles(root)) {
      let declaration: SkillAuthDeclaration | null;
      try {
        const content = await readSkillDocument(filePath);
        if (content === null) continue;
        declaration = parseSkillAuthDeclaration(content, filePath);
      } catch (error) {
        // An unrelated broken package must not prevent using this Skill.
        if (basename(dirname(filePath)) === search.skillId) throw error;
        continue;
      }
      if (declaration?.authSkillId !== search.skillId) continue;
      if (match) throw new MobileworkAuthError("SKILL_AUTH_DECLARATION_INVALID", "多个已安装 Skill 使用了相同的 authSkillId，无法确定变量声明");
      match = declaration;
    }
  }
  return match;
}
