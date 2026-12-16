// MobileWork preset reader (main process).
//
// Reads bundled presets (skills / agents / mcp) shipped in the installer under
// resources/presets. Regular presets are not auto-installed; the fixed
// required-system-skill allowlist is reconciled separately during desktop boot.
//
// Path resolution mirrors the sidecar pattern (main.mjs computerUseHelperAppPath):
//   1. MOBILEWORK_PRESETS_DIR env override (dev/testing)
//   2. process.resourcesPath/presets (packaged build, extraResources)
//   3. <repo>/apps/desktop/resources/presets (dev fallback, relative to this file)

import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mobileworkExpertsDir } from "@openwork/mobilework-paths";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_MIME = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
]);

/** Resolve the presets root directory across dev and packaged runtimes. */
export function presetsDir() {
  const candidates = [
    process.env.MOBILEWORK_PRESETS_DIR?.trim(),
    // 运行期解压落点（组件目录）：安装包里只有 presets.7z，首启才解到这里。
    process.env.MOBILEWORK_COMPONENTS_ROOT
      ? path.join(process.env.MOBILEWORK_COMPONENTS_ROOT, "presets")
      : null,
    process.resourcesPath ? path.join(process.resourcesPath, "presets") : null,
    // electron/mobilework/presets.mjs -> ../../resources/presets
    path.resolve(HERE, "..", "..", "resources", "presets"),
  ].filter(Boolean);
  return candidates.find((dir) => dir && existsSync(path.join(dir, "manifest.json"))) ?? null;
}

/**
 * Resolve a bundled preset binary (for local stdio MCP that ships an executable)
 * to an absolute path. `rel` is relative to the presets dir (e.g. "bin/win/x.exe").
 * Returns the absolute path string, or null when not found.
 */
export function resolvePresetBinary(rel) {
  const root = presetsDir();
  if (!root || !rel) return null;
  const abs = path.join(root, String(rel).replace(/\.\.+/g, "").replace(/^[\\/]+/, ""));
  return existsSync(abs) ? abs : null;
}

async function readFileSafe(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function readJsonSafe(file) {
  const raw = await readFileSafe(file);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()) : [];
}

function titleForRole(role, fallback = "") {
  if (!isRecord(role)) return fallback;
  const display = text(role.display_name) || text(role.name) || text(role.id) || fallback;
  const profession = text(role.profession);
  if (display && profession && display !== profession) return `${display} · ${profession}`;
  return display || profession || fallback;
}

function memberFromRole(role, fallbackId = "") {
  const id = safeSlug(isRecord(role) ? role.id : fallbackId) || fallbackId;
  const avatar = (isRecord(role) ? text(role.avatar) || text(role.avatar_url) : "") || (id ? `avatars/${id}.png` : "");
  return {
    id,
    title: titleForRole(role, id),
    name: isRecord(role) ? text(role.name) || text(role.display_name) : "",
    profession: isRecord(role) ? text(role.profession) : "",
    avatar,
  };
}

function safeSlug(value) {
  return String(value || "").replace(/\.\.+/g, "").replace(/[\\/]/g, "");
}

function safePresetRelativePath(rel) {
  const raw = String(rel || "").trim();
  if (!raw || raw.includes("\0") || path.isAbsolute(raw)) return "";
  const normalized = path.normalize(raw).replace(/\\/g, "/");
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) return "";
  const ext = path.extname(normalized).toLowerCase();
  return IMAGE_MIME.has(ext) ? normalized : "";
}

async function avatarDataSrc(packageDir, rel) {
  const safe = safePresetRelativePath(rel);
  if (!packageDir || !safe) return "";
  const file = path.join(packageDir, safe);
  const resolved = path.resolve(file);
  const root = path.resolve(packageDir);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return "";
  if (!existsSync(resolved)) return "";
  try {
    const bytes = await readFile(resolved);
    const mime = IMAGE_MIME.get(path.extname(safe).toLowerCase());
    return mime ? `data:${mime};base64,${bytes.toString("base64")}` : "";
  } catch {
    return "";
  }
}

/**
 * Read the preset manifest and inline the file contents for skills/agents so the
 * renderer gets everything it needs to write into a workspace on toggle. Local
 * stdio MCP entries that declare a bundled `binary` get their command resolved
 * to the absolute path (when the binary is present).
 */
export async function readPresetManifest() {
  const root = presetsDir();
  if (!root) return { version: 1, skills: [], agents: [], mcp: [] };

  const raw = await readFileSafe(path.join(root, "manifest.json"));
  if (!raw) return { version: 1, skills: [], agents: [], mcp: [] };

  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    return { version: 1, skills: [], agents: [], mcp: [] };
  }

  const skills = [];
  for (const skill of Array.isArray(manifest.skills) ? manifest.skills : []) {
    // Packaged (multi-file) skills carry metadata only; the renderer installs
    // them by folder copy (engine.installSkillPackage) instead of writing an
    // inlined SKILL.md, so their bodies are never read here.
    if (skill.packaged) {
      skills.push(skill);
      continue;
    }
    const content = skill.file ? await readFileSafe(path.join(root, skill.file)) : null;
    if (!content) continue;
    skills.push({ ...skill, content });
  }

  const agents = [];
  for (const agent of Array.isArray(manifest.agents) ? manifest.agents : []) {
    const content = agent.file ? await readFileSafe(path.join(root, agent.file)) : null;
    if (!content) continue;
    agents.push({ ...agent, content });
  }

  const mcp = [];
  for (const entry of Array.isArray(manifest.mcp) ? manifest.mcp : []) {
    const server = { ...(entry.server ?? {}) };
    // Bundled-binary local MCP: resolve the executable to an absolute path and
    // build the command. `binary` is relative to the presets dir.
    if (server.type === "local" && entry.binary) {
      const abs = resolvePresetBinary(entry.binary);
      if (abs) {
        server.command = [abs, ...(Array.isArray(server.args) ? server.args : [])];
      }
    }
    // Bundled-node-script local MCP: run a .mjs on the SAME Node that's running
    // this process (Electron's bundled Node via ELECTRON_RUN_AS_NODE) so we never
    // depend on a system `node`/`python` being on PATH. `nodeScript` is relative
    // to the presets dir.
    if (server.type === "local" && entry.nodeScript) {
      const abs = resolvePresetBinary(entry.nodeScript);
      if (abs) {
        server.command = [process.execPath, abs, ...(Array.isArray(server.args) ? server.args : [])];
        server.environment = { ...(server.environment ?? {}), ELECTRON_RUN_AS_NODE: "1" };
      }
    }
    mcp.push({ ...entry, server });
  }

  return { version: manifest.version ?? 1, skills, agents, mcp };
}

/**
 * Collect skill references bundled by an expert/team package. Primary source is
 * the package's `.opencode/skills/<dir>` entries — summon install copies those
 * directories into the shared skill root (see engine.mjs install flow), so the
 * directory names are the authoritative skill ids. expert.json declarations
 * (`common_skills` + `agent.skills` for experts, `common_skills` + `skills[].name`
 * for teams) act as a fallback for skills pulled from the cloud per tier that
 * may not be physically shipped in the package. Result is deduplicated.
 */
async function skillRefsFromPackageManifest(packageDir, packageManifest) {
  const refs = new Set();
  if (packageDir) {
    const bundledSkillsDir = path.join(packageDir, ".opencode", "skills");
    try {
      const entries = await readdir(bundledSkillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const name = entry.name.trim();
        if (name) refs.add(name);
      }
    } catch {
      // 包未携带 .opencode/skills 时按声明兜底。
    }
  }
  for (const id of strings(packageManifest?.common_skills)) refs.add(id.trim());
  if (isRecord(packageManifest?.agent)) {
    for (const id of strings(packageManifest.agent.skills)) refs.add(id.trim());
  }
  for (const item of Array.isArray(packageManifest?.skills) ? packageManifest.skills : []) {
    const name = isRecord(item) ? text(item.name) : String(item ?? "").trim();
    if (name) refs.add(name);
  }
  return [...refs].filter(Boolean);
}

/**
 * Read the bundled expert-teams manifest (card metadata only — not the full
 * package files, which installTeam copies on demand). Returns [] when absent.
 */
export async function readTeamsManifest() {
  const root = presetsDir();
  if (!root) return { version: 1, teams: [] };
  const raw = await readFileSafe(path.join(root, "teams", "manifest.json"));
  if (!raw) return { version: 1, teams: [] };
  try {
    const manifest = JSON.parse(raw);
    const teams = [];
    for (const team of Array.isArray(manifest.teams) ? manifest.teams : []) {
      const dir = teamPackageDir(team.slug);
      const packageManifest = dir ? await readJsonSafe(path.join(dir, "expert.json")) : null;
      const primarySource = isRecord(packageManifest?.primary_agent) ? packageManifest.primary_agent : null;
      const subagentSources = Array.isArray(packageManifest?.subagents) && packageManifest.subagents.length > 0
        ? packageManifest.subagents
        : team.subagents;
      const subagents = [];
      for (const sub of Array.isArray(subagentSources) ? subagentSources : []) {
        const member = memberFromRole(sub, sub?.id || "");
        if (!member.id) continue;
        // listTeams 不内联成员 data URL（全员 base64 曾撑爆 IPC ~37MB，导致胶囊选不中）。
        subagents.push({
          ...member,
          avatarSrc: "",
        });
      }
      const avatar = team.avatar || team.avatar_url || text(packageManifest?.avatar_url);
      const tags = strings(packageManifest?.tags).length > 0 ? strings(packageManifest.tags) : strings(team.tags);
      const primaryMember = memberFromRole(primarySource, team.primaryAgentId || team.slug);
      teams.push({
        ...team,
        tags,
        avatar,
        skills: await skillRefsFromPackageManifest(dir, packageManifest),
        primaryTitle: team.primaryTitle || primaryMember.title,
        primaryMember: {
          ...primaryMember,
          avatarSrc: "",
        },
        subagents,
        memberCount: Math.max(1 + subagents.length, typeof team.agentCount === "number" ? team.agentCount : 0),
        avatarSrc: await avatarDataSrc(dir, avatar),
      });
    }
    return { version: manifest.version ?? 1, teams };
  } catch {
    return { version: 1, teams: [] };
  }
}

/**
 * 云端资产统一存储（`<expertsDir>/installed/<slug>/`）召唤落盘的专家/团队包，
 * 聚合每包携带的技能引用（包内 `.opencode/skills/<dir>` 为主，expert.json 声明
 * 兜底覆盖云端按档位补拉的场景）。已安装技能列表据此隐藏随云端专家召唤带入的
 * 技能；专家卸载会移除包目录，残留技能随之回到「无来源」状态（设计行为）。
 * `slug` 传值时只聚合该单包（召唤完成后的来源打标用）；目录不存在或不可读时返回 []。
 */
export async function readStoreExpertSkillRefs(expertsDir = mobileworkExpertsDir(), slug = "") {
  const root = String(expertsDir ?? "").trim();
  if (!root) return [];
  const want = safeSlug(slug);
  const installedRoot = path.join(root, "installed");
  let entries;
  try {
    entries = await readdir(installedRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const refs = new Set();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (want && entry.name !== want) continue;
    const dir = path.join(installedRoot, entry.name);
    try {
      const packageManifest = await readJsonSafe(path.join(dir, "expert.json"));
      for (const id of await skillRefsFromPackageManifest(dir, packageManifest)) {
        refs.add(id);
      }
    } catch (error) {
      console.warn(
        "[presets] 读取统一存储专家包技能引用失败：",
        entry.name,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return [...refs].filter(Boolean);
}

/**
 * catalog 读出层的内置团队显示名覆盖：包内 expert.json 的 name 是三方交付原名
 * （如「AI+巡查专家团」），UI 显示名统一以 teams/manifest.json 为准（SSOT）。
 * 仅覆盖 preset 组的团队条目；manifest 未登记的条目保持原名。
 */
export async function applyPresetTeamDisplayNames(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;
  const { teams } = await readTeamsManifest();
  if (!Array.isArray(teams) || teams.length === 0) return entries;
  const nameBySlug = new Map(
    teams.filter((team) => team.slug && team.name).map((team) => [team.slug, team.name]),
  );
  if (nameBySlug.size === 0) return entries;
  return entries.map((entry) => {
    if (entry?.kind !== "preset" || entry.packageType !== "team") return entry;
    const name = nameBySlug.get(entry.slug);
    return name && name !== entry.name ? { ...entry, name } : entry;
  });
}

/** Absolute path to a bundled team package directory, or null when missing. */
export function teamPackageDir(slug) {
  const root = presetsDir();
  if (!root || !slug) return null;
  const safe = safeSlug(slug);
  const dir = path.join(root, "teams", safe);
  return existsSync(dir) ? dir : null;
}

/** Absolute path to a bundled single-expert package directory, or null. */
export function expertPackageDir(slug) {
  const root = presetsDir();
  if (!root || !slug) return null;
  const safe = safeSlug(slug);
  const dir = path.join(root, "experts", safe);
  return existsSync(dir) ? dir : null;
}

/** Absolute path to a bundled skill package directory, or null when missing. */
export function skillPackageDir(id) {
  const root = presetsDir();
  if (!root || !id) return null;
  const safe = safeSlug(id);
  const dir = path.join(root, "skills", safe);
  return existsSync(dir) ? dir : null;
}

/**
 * Read the bundled experts manifest (card metadata only). Returns [] when
 * absent.
 */
export async function readExpertsManifest() {
  const root = presetsDir();
  if (!root) return { version: 1, experts: [] };
  const raw = await readFileSafe(path.join(root, "experts", "manifest.json"));
  if (!raw) return { version: 1, experts: [] };
  try {
    const manifest = JSON.parse(raw);
    const experts = [];
    for (const expert of Array.isArray(manifest.experts) ? manifest.experts : []) {
      const dir = expertPackageDir(expert.id);
      const packageManifest = dir ? await readJsonSafe(path.join(dir, "expert.json")) : null;
      const agent = isRecord(packageManifest?.agent) ? packageManifest.agent : packageManifest?.primary_agent;
      const profession = text(packageManifest?.profession) || (isRecord(agent) ? text(agent.profession) : "");
      const avatar = expert.avatar || expert.avatar_url || text(packageManifest?.avatar_url);
      const tags = strings(packageManifest?.tags).length > 0 ? strings(packageManifest.tags) : strings(expert.tags);

      experts.push({
        ...expert,
        subtitle: text(packageManifest?.display_subtitle) || text(packageManifest?.subtitle) || profession || expert.subtitle,
        tags,
        avatar,
        skills: await skillRefsFromPackageManifest(dir, packageManifest),
        avatarSrc: await avatarDataSrc(dir, avatar),
      });
    }
    return { version: manifest.version ?? 1, experts };
  } catch {
    return { version: 1, experts: [] };
  }
}

/**
 * Return a preset expert's agent definition (.md content) ready to write into a
 * workspace. Two fixups vs the source:
 *   1. `mode: subagent` → `mode: primary` so a directly-summoned expert is
 *      selectable (the composer hides subagents).
 *   2. drop the `name:` frontmatter line — opencode keys file-based agents by
 *      filename, and a stray `name:` (here a Chinese display name) can make the
 *      engine register the agent under a different id, so `agent: "<id>"`
 *      fails to resolve (createUserMessage UnknownError).
 * Returns "" when missing.
 */
export async function expertAgentContent(id) {
  const root = presetsDir();
  if (!root || !id) return "";
  const safe = safeSlug(id);

  const packageDir = expertPackageDir(safe);
  if (packageDir) {
    const manifest = await readJsonSafe(path.join(packageDir, "expert.json"));
    const agentId = safeSlug(manifest?.agent?.id || manifest?.primary_agent?.id || safe);
    const raw = await readFileSafe(path.join(packageDir, ".opencode", "agents", `${agentId}.md`));
    if (raw) return raw;
  }

  const raw = await readFileSafe(path.join(root, "experts", `${safe}.md`));
  if (!raw) return "";
  // Only touch the leading frontmatter block (--- ... ---).
  const fmEnd = raw.indexOf("\n---", 3);
  if (raw.startsWith("---") && fmEnd !== -1) {
    let head = raw.slice(0, fmEnd);
    const rest = raw.slice(fmEnd);
    head = head.replace(/^mode:[ \t]*\S.*$/m, "mode: primary");
    head = head.replace(/^name:[ \t]*\S.*\r?\n/m, "");
    return head + rest;
  }
  return raw;
}
