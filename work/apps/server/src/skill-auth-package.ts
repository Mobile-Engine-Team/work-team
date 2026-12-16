import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  canonicalSkillAuthContract,
  normalizeSkillAuthContract,
  validateExternalSkillAuthContract,
  type CanonicalSkillAuthContract,
  type NormalizedSkillAuthContract,
  type SkillAuthContractViolation,
} from "@openwork/types/skill-auth-contract";

import { parseFrontmatter } from "./frontmatter.js";

const MAX_PACKAGE_ENTRIES = 4_096;
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SKILL_DOCUMENT_BYTES = 1_000_000;

export type SkillAuthVariableProvider =
  | "session"
  | "context"
  | "identity"
  | "remote-config"
  | "exchange";

export type SkillAuthVariableSensitivity = "public" | "identity" | "credential";
export type SkillAuthVariableStatus = "enabled" | "not_configured" | "disabled";

export interface SkillAuthVariableRegistration {
  name: string;
  provider: SkillAuthVariableProvider;
  sensitivity: SkillAuthVariableSensitivity;
  status: SkillAuthVariableStatus;
  unavailableCode?: "CONFIG_ENDPOINT_INVALID";
}

export interface SkillAuthRegistryPolicy {
  variables: readonly SkillAuthVariableRegistration[];
  retiredNames: readonly string[];
  // 兼容现有诊断 API 字段；当前运行时始终为空，不再隐式扩展业务键。
  atomicGroups: readonly (readonly string[])[];
}

export interface InspectedSkillAuthPackage {
  skillId: string;
  relativeRoot: string;
  version: string | null;
  contentDigest: string;
  declarationDigest: string;
  contract: CanonicalSkillAuthContract | null;
  declarationSource: NormalizedSkillAuthContract["source"] | null;
  usedLegacyIdFallback: boolean;
  fileCount: number;
  totalBytes: number;
}

export class SkillAuthPackageError extends Error {
  readonly code:
    | "SKILL_PACKAGE_UNSAFE"
    | "SKILL_AUTH_DECLARATION_INVALID";
  readonly violations: readonly SkillAuthContractViolation[];

  constructor(
    code: SkillAuthPackageError["code"],
    message: string,
    violations: readonly SkillAuthContractViolation[] = [],
  ) {
    super(message);
    this.name = "SkillAuthPackageError";
    this.code = code;
    this.violations = violations;
  }
}

function pathWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function portableRelativePath(root: string, candidate: string): string {
  const value = relative(root, candidate);
  if (!value || value === "." || !pathWithin(root, candidate)) {
    throw new SkillAuthPackageError(
      "SKILL_PACKAGE_UNSAFE",
      "Skill package path escapes the managed skills directory",
    );
  }
  return value.split(sep).join("/");
}

function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function digestJson(value: unknown): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
}

function digestFrameLength(length: number): Buffer {
  const frame = Buffer.alloc(8);
  frame.writeBigUInt64BE(BigInt(length));
  return frame;
}

async function readRegularFile(filePath: string, expectedSize: number): Promise<Buffer> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, "r");
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size !== expectedSize) {
      throw new SkillAuthPackageError(
        "SKILL_PACKAGE_UNSAFE",
        "Skill package changed while it was being inspected",
      );
    }
    const bytes = Buffer.alloc(expectedSize);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    if (offset !== expectedSize) {
      throw new SkillAuthPackageError(
        "SKILL_PACKAGE_UNSAFE",
        "Skill package changed while it was being inspected",
      );
    }
    return bytes;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function collectPackageFiles(packageRoot: string): Promise<{
  files: { absolutePath: string; relativePath: string; size: number }[];
  totalBytes: number;
}> {
  const files: { absolutePath: string; relativePath: string; size: number }[] = [];
  const stack = [packageRoot];
  let totalBytes = 0;
  let entryCount = 0;

  while (stack.length > 0) {
    const directory = stack.pop();
    if (!directory) continue;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      entryCount += 1;
      if (entryCount > MAX_PACKAGE_ENTRIES) {
        throw new SkillAuthPackageError(
          "SKILL_PACKAGE_UNSAFE",
          `Skill package exceeds ${MAX_PACKAGE_ENTRIES} entries`,
        );
      }
      const absolutePath = join(directory, entry.name);
      const metadata = await lstat(absolutePath);
      if (metadata.isSymbolicLink()) {
        throw new SkillAuthPackageError(
          "SKILL_PACKAGE_UNSAFE",
          "Skill package must not contain symbolic links or junctions",
        );
      }
      if (metadata.isDirectory()) {
        stack.push(absolutePath);
        continue;
      }
      if (!metadata.isFile()) {
        throw new SkillAuthPackageError(
          "SKILL_PACKAGE_UNSAFE",
          "Skill package must contain regular files only",
        );
      }
      if (metadata.size > MAX_SINGLE_FILE_BYTES) {
        throw new SkillAuthPackageError(
          "SKILL_PACKAGE_UNSAFE",
          `Skill package contains a file larger than ${MAX_SINGLE_FILE_BYTES} bytes`,
        );
      }
      totalBytes += metadata.size;
      if (totalBytes > MAX_PACKAGE_BYTES) {
        throw new SkillAuthPackageError(
          "SKILL_PACKAGE_UNSAFE",
          `Skill package exceeds ${MAX_PACKAGE_BYTES} bytes`,
        );
      }
      files.push({
        absolutePath,
        relativePath: portableRelativePath(packageRoot, absolutePath),
        size: metadata.size,
      });
    }
  }

  files.sort((left, right) => compareUtf8(left.relativePath, right.relativePath));
  return { files, totalBytes };
}

function packageSkillId(frontmatter: Record<string, unknown>, directoryName: string): string {
  const name = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
  return name || directoryName;
}

export async function inspectInstalledSkillAuthPackage(input: {
  skillsRoot: string;
  packageRoot: string;
}): Promise<InspectedSkillAuthPackage> {
  const skillsRoot = resolve(input.skillsRoot);
  const packageRoot = resolve(input.packageRoot);
  if (!pathWithin(skillsRoot, packageRoot) || packageRoot === skillsRoot) {
    throw new SkillAuthPackageError(
      "SKILL_PACKAGE_UNSAFE",
      "Skill package is outside the managed skills directory",
    );
  }

  const rootMetadata = await lstat(packageRoot);
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    throw new SkillAuthPackageError(
      "SKILL_PACKAGE_UNSAFE",
      "Skill package root must be a regular directory",
    );
  }
  const skillsRealPath = await realpath(skillsRoot);
  const packageRealPath = await realpath(packageRoot);
  if (!pathWithin(skillsRealPath, packageRealPath)) {
    throw new SkillAuthPackageError(
      "SKILL_PACKAGE_UNSAFE",
      "Skill package resolves outside the managed skills directory",
    );
  }

  const { files, totalBytes } = await collectPackageFiles(packageRoot);
  const skillDocument = files.find((file) => file.relativePath === "SKILL.md");
  if (!skillDocument || skillDocument.size > MAX_SKILL_DOCUMENT_BYTES) {
    throw new SkillAuthPackageError(
      "SKILL_AUTH_DECLARATION_INVALID",
      "Skill package must contain a valid SKILL.md",
    );
  }

  const contentHash = createHash("sha256");
  contentHash.update("mobilework-skill-package-v1\0", "utf8");
  let skillDocumentBytes: Buffer | null = null;
  for (const file of files) {
    const bytes = await readRegularFile(file.absolutePath, file.size);
    const relativePathBytes = Buffer.from(file.relativePath, "utf8");
    contentHash.update(digestFrameLength(relativePathBytes.length));
    contentHash.update(relativePathBytes);
    contentHash.update(digestFrameLength(bytes.length));
    contentHash.update(bytes);
    if (file.relativePath === "SKILL.md") skillDocumentBytes = bytes;
  }
  if (!skillDocumentBytes) {
    throw new SkillAuthPackageError(
      "SKILL_AUTH_DECLARATION_INVALID",
      "Skill package must contain SKILL.md",
    );
  }

  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseFrontmatter(skillDocumentBytes.toString("utf8")).data;
  } catch {
    throw new SkillAuthPackageError(
      "SKILL_AUTH_DECLARATION_INVALID",
      "SKILL.md frontmatter is invalid YAML",
    );
  }

  const directoryName = basename(packageRoot);
  const normalized = normalizeSkillAuthContract(frontmatter, { directoryName });
  const relativeRoot = portableRelativePath(skillsRoot, packageRoot);
  const contentDigest = `sha256:${contentHash.digest("hex")}`;
  if (!normalized) {
    return {
      skillId: packageSkillId(frontmatter, directoryName),
      relativeRoot,
      version: null,
      contentDigest,
      declarationDigest: digestJson(null),
      contract: null,
      declarationSource: null,
      usedLegacyIdFallback: false,
      fileCount: files.length,
      totalBytes,
    };
  }

  const violations = validateExternalSkillAuthContract(normalized, {
    directoryName,
  });
  if (violations.length > 0) {
    throw new SkillAuthPackageError(
      "SKILL_AUTH_DECLARATION_INVALID",
      "Skill authentication declaration is invalid",
      violations,
    );
  }

  const contract = canonicalSkillAuthContract(normalized);
  return {
    skillId: normalized.authSkillId,
    relativeRoot,
    version: normalized.packageVersion,
    contentDigest,
    declarationDigest: digestJson(contract),
    contract,
    declarationSource: normalized.source,
    usedLegacyIdFallback: normalized.usedLegacyIdFallback,
    fileCount: files.length,
    totalBytes,
  };
}

export async function discoverInstalledSkillPackageRoots(skillsRoot: string): Promise<string[]> {
  const root = resolve(skillsRoot);
  const discovered: string[] = [];
  const firstLevel = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of firstLevel) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    const candidate = join(root, entry.name);
    const direct = await lstat(join(candidate, "SKILL.md")).catch(() => null);
    if (direct?.isFile() && !direct.isSymbolicLink()) {
      discovered.push(candidate);
      continue;
    }
    const nested = await readdir(candidate, { withFileTypes: true }).catch(() => []);
    for (const child of nested) {
      if (!child.isDirectory() || child.isSymbolicLink() || child.name.startsWith(".")) continue;
      const nestedRoot = join(candidate, child.name);
      const nestedSkill = await lstat(join(nestedRoot, "SKILL.md")).catch(() => null);
      if (nestedSkill?.isFile() && !nestedSkill.isSymbolicLink()) discovered.push(nestedRoot);
    }
  }
  return discovered.sort((left, right) => compareUtf8(
    portableRelativePath(root, left),
    portableRelativePath(root, right),
  ));
}
