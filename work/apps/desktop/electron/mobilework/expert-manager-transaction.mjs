import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  calculateMyExpertRevision,
  inspectMyExpertPackage,
  myExpertsDir,
  snapshotMyExpertPackage,
  withMyExpertPackageLock,
} from "./my-experts.mjs";

const execFileAsync = promisify(execFile);

export const EXPERT_MANAGER_LIMITS = Object.freeze({
  manifestBytes: 512 * 1024,
  resourceBytes: 256 * 1024,
  contextBytes: 2 * 1024 * 1024,
  updateBytes: 512 * 1024,
  diffBytes: 2 * 1024 * 1024,
  resourceCount: 64,
  proposalCount: 16,
  proposalTtlMs: 15 * 60 * 1000,
});

const REVISION_RE = /^[a-f0-9]{64}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FORBIDDEN_ABSOLUTE_PATH_RE = /(?:^|[\s`"'(])(?:\/(?:Users|home|private|Volumes)\/[^\s`"')]+|[A-Za-z]:[\\/][^\s`"')]+|~\/(?:\.agents|\.mobilework|\.config)\/[^\s`"')]+)/m;

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function errorResult(error, fallbackCode = "expert-manager-failed") {
  return {
    ok: false,
    errorCode: typeof error?.code === "string" ? error.code : fallbackCode,
    error: error instanceof Error ? error.message : String(error || "专家修改失败"),
  };
}

function fail(code, message) {
  /** @type {Error & { code?: string }} */
  const error = new Error(message);
  error.code = code;
  throw error;
}

function byteLength(value) {
  return Buffer.byteLength(value, "utf8");
}

function safeJsonClone(value, field) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    fail("invalid-proposal", `${field} 必须是可序列化 JSON`);
  }
  if (encoded === undefined) fail("invalid-proposal", `${field} 必须是可序列化 JSON`);
  return { value: JSON.parse(encoded), encoded };
}

function assertExpectedRevision(value) {
  if (typeof value !== "string" || !REVISION_RE.test(value)) {
    fail("invalid-revision", "expectedRevision 必须是完整的小写 SHA-256 revision");
  }
  return value;
}

function assertSlug(value) {
  if (typeof value !== "string" || !SLUG_RE.test(value)) {
    fail("invalid-slug", "专家 slug 无效");
  }
  return value;
}

function safePackagePath(value, field, prefix) {
  if (typeof value !== "string" || !value || value.includes("\0") || path.isAbsolute(value)) {
    fail("invalid-resource-path", `${field} 必须是包内相对路径`);
  }
  const normalized = path.posix.normalize(value.replaceAll("\\", "/"));
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    fail("invalid-resource-path", `${field} 不能逃逸专家包`);
  }
  if (prefix && !normalized.startsWith(`${prefix.replace(/\/$/, "")}/`)) {
    fail("invalid-resource-path", `${field} 必须位于 ${prefix}/`);
  }
  if (normalized.length > 240) fail("invalid-resource-path", `${field} 过长`);
  return normalized;
}

function assertNoAbsolutePaths(value, field) {
  if (typeof value === "string") {
    if (FORBIDDEN_ABSOLUTE_PATH_RE.test(value)) {
      fail("non-portable-source", `${field} 包含本机绝对路径，不能发送给模型`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAbsolutePaths(item, `${field}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, nested] of Object.entries(value)) {
    assertNoAbsolutePaths(nested, `${field}.${key}`);
  }
}

function packageIdentity(manifest) {
  if (!isRecord(manifest)) fail("invalid-manifest", "expert.json 根必须是对象");
  const slug = assertSlug(manifest.slug);
  const kind = manifest.type;
  if (kind !== "expert" && kind !== "team") fail("invalid-manifest", "expert.json.type 必须是 expert 或 team");
  const primary = kind === "team" ? manifest.primary_agent : manifest.agent;
  if (!isRecord(primary) || typeof primary.id !== "string" || !SLUG_RE.test(primary.id)) {
    fail("invalid-manifest", "expert.json 缺少有效的主 Agent ID");
  }
  return { slug, kind, primaryAgentId: primary.id };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameJsonValue(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function assertConversationChangeScope(currentManifest, proposedManifest) {
  if (!sameJsonValue(currentManifest.mcp_servers, proposedManifest.mcp_servers)) {
    fail(
      "unsupported-conversation-change",
      "原对话不能修改 MCP 声明；请前往“我的专家”管理页进行结构性变更",
    );
  }
  const currentExtensions = isRecord(currentManifest.runtime_extensions)
    ? currentManifest.runtime_extensions
    : {};
  const proposedExtensions = isRecord(proposedManifest.runtime_extensions)
    ? proposedManifest.runtime_extensions
    : {};
  const knowledgeFields = new Set(["reference_files", "references"]);
  for (const field of new Set([...Object.keys(currentExtensions), ...Object.keys(proposedExtensions)])) {
    if (knowledgeFields.has(field)) continue;
    if (!sameJsonValue(currentExtensions[field], proposedExtensions[field])) {
      fail(
        "unsupported-conversation-change",
        `原对话不能修改 runtime_extensions.${field}；请前往“我的专家”管理页进行结构性变更`,
      );
    }
  }
}

function packageResources(manifest, field = "expert.json.package_resources") {
  const raw = manifest.package_resources ?? [];
  if (!Array.isArray(raw) || raw.length > EXPERT_MANAGER_LIMITS.resourceCount) {
    fail("invalid-resources", `${field} 必须是最多 ${EXPERT_MANAGER_LIMITS.resourceCount} 项的数组`);
  }
  const resources = [];
  const seen = new Set();
  raw.forEach((item, index) => {
    if (!isRecord(item)) fail("invalid-resources", `${field}[${index}] 必须是对象`);
    const supported = new Set(["path", "kind", "sha256"]);
    const unknown = Object.keys(item).filter((key) => !supported.has(key));
    if (unknown.length) fail("invalid-resources", `${field}[${index}] 包含不支持字段：${unknown.join("、")}`);
    const resourcePath = safePackagePath(item.path, `${field}[${index}].path`, ".opencode/skills");
    if (seen.has(resourcePath)) fail("invalid-resources", `${field}[${index}].path 重复`);
    seen.add(resourcePath);
    if (item.kind !== "text" && item.kind !== "binary") {
      fail("invalid-resources", `${field}[${index}].kind 必须是 text 或 binary`);
    }
    if (item.sha256 !== undefined && (typeof item.sha256 !== "string" || !REVISION_RE.test(item.sha256))) {
      fail("invalid-resources", `${field}[${index}].sha256 无效`);
    }
    resources.push({ path: resourcePath, kind: item.kind, sha256: item.sha256 });
  });
  return resources;
}

async function readUtf8Resource(root, resource, total) {
  const absolute = path.join(root, resource.path);
  const resolved = path.resolve(absolute);
  const resolvedRoot = path.resolve(root);
  if (!resolved.startsWith(`${resolvedRoot}${path.sep}`)) fail("invalid-resource-path", "资源路径逃逸专家包");
  const bytes = await readFile(resolved);
  if (bytes.byteLength > EXPERT_MANAGER_LIMITS.resourceBytes) {
    fail("source-too-large", `资源超过 ${EXPERT_MANAGER_LIMITS.resourceBytes} 字节：${resource.path}`);
  }
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("invalid-resource", `声明为 text 的资源不是 UTF-8：${resource.path}`);
  }
  assertNoAbsolutePaths(content, resource.path);
  total.bytes += bytes.byteLength;
  if (total.bytes > EXPERT_MANAGER_LIMITS.contextBytes) {
    fail("source-too-large", "可编辑专家上下文总量超过安全上限");
  }
  return { path: resource.path, content };
}

export function expertManagerGeneratorArgs(input, generatorPath) {
  const args = [
    generatorPath,
    "--manifest", path.join(input.inputDir, "expert.json"),
    "--output-dir", input.outputDir,
    "--force",
  ];
  if (input.controlledTarget) {
    args.push("--expected-revision", input.expectedRevision);
  } else {
    // Proposal generation writes only to a main-process-owned temporary parent.
    // MobileWork's host contract otherwise routes an unqualified --output-dir
    // back to MOBILEWORK_MY_EXPERTS_DIR and rejects the isolated staging root.
    args.push("--creation-target", "custom");
  }
  return args;
}

async function defaultGeneratePackage(input, runtime) {
  const generatorPath = runtime?.generatorPath;
  const validatorPath = runtime?.validatorPath;
  const pythonExecutable = runtime?.pythonExecutable;
  if (!generatorPath || !validatorPath || !pythonExecutable) {
    fail("manager-runtime-missing", "专家管理器 generator 或 validator 不可用");
  }
  const args = expertManagerGeneratorArgs(input, generatorPath);
  const env = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    ...(input.controlledTarget ? { MOBILEWORK_EXPERT_MANAGER_TARGET: input.controlledTarget } : {}),
  };
  // 生成与校验都在宿主管理的提案输入目录执行，不继承桌面进程的启动目录。
  const options = { cwd: input.inputDir, env, maxBuffer: 16 * 1024 * 1024 };
  await execFileAsync(pythonExecutable, args, options);
  const packageDir = input.controlledTarget ?? path.join(input.outputDir, input.slug);
  await execFileAsync(pythonExecutable, [validatorPath, packageDir], options);
  return packageDir;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeProposalInputs(snapshotDir, currentManifest, proposalManifest, resourceUpdates, inputDir) {
  await mkdir(inputDir, { recursive: true });
  const currentResources = new Map(packageResources(currentManifest).map((item) => [item.path, item]));
  const proposedResources = packageResources(proposalManifest, "proposal.manifest.package_resources");
  const updates = new Map();
  let updateBytes = 0;
  for (const [index, update] of resourceUpdates.entries()) {
    if (!isRecord(update) || Object.keys(update).sort().join(",") !== "content,path") {
      fail("invalid-proposal", `proposal.resourceUpdates[${index}] 只能包含 path 和 content`);
    }
    const resourcePath = safePackagePath(update.path, `proposal.resourceUpdates[${index}].path`, ".opencode/skills");
    if (updates.has(resourcePath)) fail("invalid-proposal", `重复的 resource update：${resourcePath}`);
    if (typeof update.content !== "string") fail("invalid-proposal", `${resourcePath} 的 content 必须是字符串`);
    const size = byteLength(update.content);
    if (size > EXPERT_MANAGER_LIMITS.resourceBytes) fail("proposal-too-large", `资源更新过大：${resourcePath}`);
    updateBytes += size;
    if (updateBytes > EXPERT_MANAGER_LIMITS.updateBytes) fail("proposal-too-large", "资源更新总量超过安全上限");
    assertNoAbsolutePaths(update.content, `proposal.resourceUpdates.${resourcePath}`);
    updates.set(resourcePath, update.content);
  }

  const currentBinary = [...currentResources.values()].filter((item) => item.kind === "binary");
  const proposedBinary = proposedResources.filter((item) => item.kind === "binary");
  if (
    currentBinary.length !== proposedBinary.length
    || currentBinary.some((item) => !proposedBinary.some((candidate) => candidate.path === item.path && candidate.sha256 === item.sha256))
  ) {
    fail("binary-resource-change", "原对话管理不能新增、删除或修改二进制 package resource");
  }

  for (const resource of proposedResources) {
    const current = currentResources.get(resource.path);
    let bytes;
    if (resource.kind === "binary") {
      bytes = await readFile(path.join(snapshotDir, resource.path));
    } else if (updates.has(resource.path)) {
      bytes = Buffer.from(updates.get(resource.path), "utf8");
    } else if (current?.kind === "text") {
      bytes = await readFile(path.join(snapshotDir, resource.path));
      if (bytes.byteLength > EXPERT_MANAGER_LIMITS.resourceBytes) {
        fail("source-too-large", `资源超过安全上限：${resource.path}`);
      }
    } else {
      fail("missing-resource-content", `新增文本资源必须提供 content：${resource.path}`);
    }
    const target = path.join(inputDir, resource.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
    resource.sha256 = sha256(bytes);
  }
  for (const updatePath of updates.keys()) {
    if (!proposedResources.some((item) => item.kind === "text" && item.path === updatePath)) {
      fail("invalid-proposal", `resource update 未被 manifest 声明为 text：${updatePath}`);
    }
  }
  proposalManifest.package_resources = proposedResources;

  const avatars = path.join(snapshotDir, "avatars");
  if (existsSync(avatars)) await cp(avatars, path.join(inputDir, "avatars"), { recursive: true });
  await writeFile(path.join(inputDir, "expert.json"), `${JSON.stringify(proposalManifest, null, 2)}\n`, "utf8");
}

function diffSection(label, before, after) {
  if (before === after) return "";
  const removed = before.split("\n").map((line) => `-${line}`).join("\n");
  const added = after.split("\n").map((line) => `+${line}`).join("\n");
  return [`--- a/${label}`, `+++ b/${label}`, "@@ complete source file @@", removed, added].join("\n");
}

async function buildIndependentDiff(snapshotDir, stagedPackageDir, currentManifest, stagedManifest) {
  const sections = [];
  sections.push(diffSection(
    "expert.json",
    `${JSON.stringify(currentManifest, null, 2)}\n`,
    `${JSON.stringify(stagedManifest, null, 2)}\n`,
  ));
  const paths = new Set([
    ...packageResources(currentManifest).filter((item) => item.kind === "text").map((item) => item.path),
    ...packageResources(stagedManifest).filter((item) => item.kind === "text").map((item) => item.path),
  ]);
  for (const resourcePath of [...paths].sort()) {
    const before = await readFile(path.join(snapshotDir, resourcePath), "utf8").catch(() => "");
    const after = await readFile(path.join(stagedPackageDir, resourcePath), "utf8").catch(() => "");
    sections.push(diffSection(resourcePath, before, after));
  }
  const diff = sections.filter(Boolean).join("\n\n");
  if (!diff) fail("empty-proposal", "提案没有产生 source-of-truth 变化");
  if (byteLength(diff) > EXPERT_MANAGER_LIMITS.diffBytes) {
    fail("diff-too-large", "提案差异超过可安全确认的大小上限，请缩小修改范围");
  }
  return diff;
}

function buildIndependentSummary(currentManifest, stagedManifest) {
  const changed = [...new Set([...Object.keys(currentManifest), ...Object.keys(stagedManifest)])]
    .filter((key) => JSON.stringify(currentManifest[key]) !== JSON.stringify(stagedManifest[key]))
    .sort();
  const currentResources = new Map(packageResources(currentManifest).map((item) => [item.path, item.sha256]));
  const stagedResources = new Map(packageResources(stagedManifest).map((item) => [item.path, item.sha256]));
  const resourceChanges = [...new Set([...currentResources.keys(), ...stagedResources.keys()])]
    .filter((key) => currentResources.get(key) !== stagedResources.get(key));
  const parts = [
    changed.length ? `expert.json 字段：${changed.join("、")}` : "expert.json 字段未改变",
    resourceChanges.length ? `文本资源：${resourceChanges.join("、")}` : "文本资源未改变",
  ];
  return parts.join("；");
}

export function createExpertManagerTransactionService(overrides = {}) {
  const deps = {
    calculateRevision: calculateMyExpertRevision,
    generatePackage: defaultGeneratePackage,
    inspectPackage: inspectMyExpertPackage,
    myExpertsRoot: myExpertsDir,
    now: () => Date.now(),
    snapshotPackage: snapshotMyExpertPackage,
    withPackageLock: withMyExpertPackageLock,
    ...overrides,
  };
  const proposals = new Map();

  async function cleanupProposal(proposalId) {
    const entry = proposals.get(proposalId);
    if (!entry) return false;
    proposals.delete(proposalId);
    clearTimeout(entry.timer);
    await rm(entry.temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    return true;
  }

  async function pruneExpired() {
    const now = deps.now();
    await Promise.all(
      [...proposals.values()]
        .filter((entry) => entry.expiresAt <= now && entry.state !== "committing")
        .map((entry) => cleanupProposal(entry.proposalId)),
    );
  }

  async function prepareContext({ slug, expectedRevision }) {
    try {
      const safeSlug = assertSlug(slug);
      const revision = assertExpectedRevision(expectedRevision);
      const snapshot = await deps.withPackageLock(safeSlug, () => deps.snapshotPackage(safeSlug, revision));
      if (!snapshot.ok) return snapshot;
      try {
        const raw = JSON.parse(await readFile(path.join(snapshot.snapshotDir, "expert.json"), "utf8"));
        const identity = packageIdentity(raw);
        if (identity.slug !== safeSlug || identity.kind !== snapshot.kind || identity.primaryAgentId !== snapshot.primaryAgentId) {
          fail("identity-mismatch", "专家源包身份核验失败");
        }
        assertNoAbsolutePaths(raw, "expert.json");
        const encoded = JSON.stringify(raw);
        const total = { bytes: byteLength(encoded) };
        if (total.bytes > EXPERT_MANAGER_LIMITS.manifestBytes) fail("source-too-large", "expert.json 超过安全上限");
        const resources = [];
        for (const resource of packageResources(raw).filter((item) => item.kind === "text")) {
          resources.push(await readUtf8Resource(snapshot.snapshotDir, resource, total));
        }
        return {
          ok: true,
          slug: safeSlug,
          kind: identity.kind,
          primaryAgentId: identity.primaryAgentId,
          revision,
          manifest: raw,
          resources,
          limits: {
            manifestBytes: EXPERT_MANAGER_LIMITS.manifestBytes,
            resourceBytes: EXPERT_MANAGER_LIMITS.resourceBytes,
            updateBytes: EXPERT_MANAGER_LIMITS.updateBytes,
          },
        };
      } finally {
        await rm(snapshot.temporaryRoot, { recursive: true, force: true });
      }
    } catch (error) {
      return errorResult(error, "context-failed");
    }
  }

  async function createProposal({ slug, expectedRevision, proposal }, runtime) {
    let temporaryRoot = null;
    let snapshot = null;
    try {
      await pruneExpired();
      if (proposals.size >= EXPERT_MANAGER_LIMITS.proposalCount) {
        fail("too-many-proposals", "待确认的专家提案过多，请先确认、取消或等待过期");
      }
      const safeSlug = assertSlug(slug);
      const revision = assertExpectedRevision(expectedRevision);
      const cloned = safeJsonClone(proposal, "proposal");
      if (byteLength(cloned.encoded) > EXPERT_MANAGER_LIMITS.manifestBytes + EXPERT_MANAGER_LIMITS.updateBytes) {
        fail("proposal-too-large", "结构化提案超过安全上限");
      }
      const structured = cloned.value;
      if (!isRecord(structured) || Object.keys(structured).sort().join(",") !== "manifest,resourceUpdates,version") {
        fail("invalid-proposal", "proposal 只能包含 version、manifest 和 resourceUpdates");
      }
      if (structured.version !== 1 || !isRecord(structured.manifest) || !Array.isArray(structured.resourceUpdates)) {
        fail("invalid-proposal", "proposal schema 无效");
      }
      const manifestBytes = byteLength(JSON.stringify(structured.manifest));
      if (manifestBytes > EXPERT_MANAGER_LIMITS.manifestBytes) fail("proposal-too-large", "proposal.manifest 超过安全上限");
      assertNoAbsolutePaths(structured.manifest, "proposal.manifest");

      snapshot = await deps.withPackageLock(safeSlug, () => deps.snapshotPackage(safeSlug, revision));
      if (!snapshot.ok) return snapshot;
      const currentManifest = JSON.parse(await readFile(path.join(snapshot.snapshotDir, "expert.json"), "utf8"));
      const currentIdentity = packageIdentity(currentManifest);
      const requestedIdentity = packageIdentity(structured.manifest);
      if (
        requestedIdentity.slug !== currentIdentity.slug
        || requestedIdentity.kind !== currentIdentity.kind
        || requestedIdentity.primaryAgentId !== currentIdentity.primaryAgentId
      ) {
        fail("identity-change", "提案不能修改 slug、专家类型或主 Agent ID");
      }
      assertConversationChangeScope(currentManifest, structured.manifest);

      temporaryRoot = await mkdtemp(path.join(os.tmpdir(), `mobilework-expert-proposal-${safeSlug}-`));
      const inputDir = path.join(temporaryRoot, "input");
      const outputDir = path.join(temporaryRoot, "generated");
      await mkdir(outputDir, { recursive: true });
      await writeProposalInputs(
        snapshot.snapshotDir,
        currentManifest,
        structured.manifest,
        structured.resourceUpdates,
        inputDir,
      );
      const stagedPackageDir = await deps.generatePackage({
        inputDir,
        outputDir,
        slug: safeSlug,
        controlledTarget: null,
        expectedRevision: revision,
      }, runtime);
      const stagedManifest = JSON.parse(await readFile(path.join(stagedPackageDir, "expert.json"), "utf8"));
      const stagedIdentity = packageIdentity(stagedManifest);
      if (
        stagedIdentity.slug !== currentIdentity.slug
        || stagedIdentity.kind !== currentIdentity.kind
        || stagedIdentity.primaryAgentId !== currentIdentity.primaryAgentId
      ) {
        fail("identity-change", "generator 输出改变了专家身份");
      }
      const proposedRevision = await deps.calculateRevision(stagedPackageDir);
      if (proposedRevision === revision) fail("empty-proposal", "提案没有产生专家包变化");
      const diff = await buildIndependentDiff(snapshot.snapshotDir, stagedPackageDir, currentManifest, stagedManifest);
      const summary = buildIndependentSummary(currentManifest, stagedManifest);
      const inputRevision = await deps.calculateRevision(inputDir);
      const proposalId = randomUUID();
      const expiresAt = deps.now() + (overrides.proposalTtlMs ?? EXPERT_MANAGER_LIMITS.proposalTtlMs);
      const timer = setTimeout(() => {
        const current = proposals.get(proposalId);
        if (current?.state === "pending") void cleanupProposal(proposalId);
      }, Math.max(1, expiresAt - deps.now()));
      timer.unref?.();
      proposals.set(proposalId, {
        proposalId,
        slug: safeSlug,
        kind: currentIdentity.kind,
        primaryAgentId: currentIdentity.primaryAgentId,
        expectedRevision: revision,
        proposedRevision,
        inputRevision,
        inputDir,
        stagedPackageDir,
        temporaryRoot,
        expiresAt,
        timer,
        state: "pending",
        // 摘要与差异随条目留存到 TTL：提案由引擎侧工具发起时，创建的返回值到不了
        // 渲染层，确认卡要按 proposalId 单独读回来展示。上限由 diffBytes ×
        // proposalCount 封顶，与创建时的限额同源。
        summary,
        diff,
      });
      temporaryRoot = null;
      return {
        ok: true,
        proposalId,
        slug: safeSlug,
        expectedRevision: revision,
        proposedRevision,
        summary,
        diff,
        expiresAt,
      };
    } catch (error) {
      return errorResult(error, "proposal-failed");
    } finally {
      if (snapshot?.temporaryRoot) await rm(snapshot.temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
      if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function commitProposal({ proposalId }, runtime) {
    await pruneExpired();
    const entry = typeof proposalId === "string" ? proposals.get(proposalId) : null;
    if (!entry) return { ok: false, errorCode: "proposal-expired", error: "专家修改提案不存在或已过期" };
    if (entry.state !== "pending") return { ok: false, errorCode: "proposal-busy", error: "专家修改提案正在提交" };
    entry.state = "committing";
    try {
      const current = await deps.inspectPackage(entry.slug);
      if (
        !current.ok
        || current.revision !== entry.expectedRevision
        || current.kind !== entry.kind
        || current.primaryAgentId !== entry.primaryAgentId
      ) {
        fail("revision-conflict", "专家包已被更新，请基于最新版本重新生成提案");
      }
      if (await deps.calculateRevision(entry.inputDir) !== entry.inputRevision) {
        fail("proposal-tampered", "专家修改提案输入在确认前发生变化");
      }
      if (await deps.calculateRevision(entry.stagedPackageDir) !== entry.proposedRevision) {
        fail("proposal-tampered", "专家修改 staging 在确认前发生变化");
      }
      await deps.generatePackage({
        inputDir: entry.inputDir,
        outputDir: deps.myExpertsRoot(),
        slug: entry.slug,
        controlledTarget: current.packageDir,
        expectedRevision: entry.expectedRevision,
      }, runtime);
      const committed = await deps.inspectPackage(entry.slug);
      if (
        !committed.ok
        || committed.revision !== entry.proposedRevision
        || committed.kind !== entry.kind
        || committed.primaryAgentId !== entry.primaryAgentId
      ) {
        fail("commit-readback-failed", "专家包提交后 revision 或身份读回不一致");
      }
      return {
        ok: true,
        slug: entry.slug,
        kind: entry.kind,
        primaryAgentId: entry.primaryAgentId,
        previousRevision: entry.expectedRevision,
        revision: committed.revision,
        validator: "passed",
      };
    } catch (error) {
      const result = errorResult(error, "commit-failed");
      const current = await deps.inspectPackage(entry.slug).catch(() => null);
      return {
        ...result,
        sourceChanged: Boolean(current?.ok && current.revision === entry.proposedRevision),
        ...(current?.ok && current.revision ? { revision: current.revision } : {}),
      };
    } finally {
      await cleanupProposal(entry.proposalId);
    }
  }

  async function cancelProposal({ proposalId }) {
    await pruneExpired();
    const entry = typeof proposalId === "string" ? proposals.get(proposalId) : null;
    if (!entry) return { ok: false, errorCode: "proposal-expired", error: "专家修改提案不存在或已过期" };
    if (entry.state !== "pending") return { ok: false, errorCode: "proposal-busy", error: "专家修改提案正在提交，不能取消" };
    await cleanupProposal(entry.proposalId);
    return { ok: true, cancelled: true };
  }

  /**
   * 按 proposalId 读回一份待确认提案。渲染层的确认卡据此展示差异 —— 提案由引擎侧
   * 工具发起时，createProposal 的返回值只到模型那一侧，渲染层没有第二条获取途径。
   * 只读，不改变提案状态；读不到即代表已确认、已取消或已过期。
   */
  async function describeProposal({ proposalId }) {
    await pruneExpired();
    const entry = typeof proposalId === "string" ? proposals.get(proposalId) : null;
    if (!entry) return { ok: false, errorCode: "proposal-expired", error: "专家修改提案不存在或已过期" };
    return {
      ok: true,
      proposalId: entry.proposalId,
      slug: entry.slug,
      kind: entry.kind,
      primaryAgentId: entry.primaryAgentId,
      expectedRevision: entry.expectedRevision,
      proposedRevision: entry.proposedRevision,
      summary: entry.summary,
      diff: entry.diff,
      expiresAt: entry.expiresAt,
      state: entry.state,
    };
  }

  return {
    prepareContext,
    createProposal,
    describeProposal,
    commitProposal,
    cancelProposal,
    pendingCount: () => proposals.size,
    clear: async () => {
      await Promise.all([...proposals.keys()].map((proposalId) => cleanupProposal(proposalId)));
    },
  };
}
