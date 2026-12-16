// One-shot generator: bundle the mobilework-skills-marketplace skills into the
// installer presets and merge them into the preset manifest.
//
// Source: ../../../../mobilework-skills-marketplace/ (sibling of the openwork
// repo), containing:
//   skills/<source>/SKILL.md + _skillhub_meta.json (+ optional scripts/assets)
//   marketplace.json — curated card metadata (zh name/description, tags)
//   icons/<name>.{svg,png} — partial per-skill icon coverage (~115/268)
//
// Output (committed to the repo, shipped via electron-builder extraResources):
//   apps/desktop/resources/presets/skills/<source>/  — copied skill package
//   apps/desktop/resources/presets/manifest.json     — merged manifest (skills
//     replaced, agents/mcp preserved). Skill entries are `packaged: true` with
//     no inlined `content`; the app installs them by folder copy on demand.
//   apps/app/public/skill-icons/<name>.{svg,png}      — resolved skill icons
//
// Run: node apps/desktop/scripts/build-skill-presets.mjs

import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS } from "../electron/mobilework/mobilework-skill-creator-policy.mjs";
import { REQUIRED_SYSTEM_SKILL_IDS } from "../electron/mobilework/system-skill-policy.mjs";
import {
  manifestOnlyPresetSkills,
  preservedUnpublishedSkillIds,
  publicPresetSkill,
  shouldRemovePresetSkillDirectory,
} from "./build-skill-presets-policy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const HOME_DIR = process.env.HOME || "/Users/xiaodong";
const MARKET_ROOT_CANDIDATES = [
  path.join(HOME_DIR, ".workbuddy", "skills-marketplace"),
  path.resolve(REPO_ROOT, "..", "mobilework-skills-marketplace"),
  path.resolve(REPO_ROOT, "..", "..", "internal", "skills", "workbuddy", "mobilework-skills-marketplace"),
];
const P0_ALLOWLIST = path.resolve(HERE, "..", "resources", "presets", "p0-allowlist.json");

function resolveExistingDir(candidates) {
  return candidates.find((dir) => existsSync(dir)) ?? candidates[0];
}

function resolveExistingDirs(candidates) {
  return candidates.filter((dir) => existsSync(dir));
}

// scripts/ -> apps/desktop -> apps -> openwork -> project root -> mobilework-skills-marketplace
const MARKET_ROOTS = resolveExistingDirs(MARKET_ROOT_CANDIDATES);
const MARKET_ROOT = resolveExistingDir(MARKET_ROOT_CANDIDATES);
const SOURCE_SKILL_ROOTS = (MARKET_ROOTS.length > 0 ? MARKET_ROOTS : [MARKET_ROOT])
  .map((root) => path.join(root, "skills"))
  .filter((dir) => existsSync(dir));
const MARKETPLACE_JSONS = MARKET_ROOTS.map((root) => path.join(root, "marketplace.json")).filter((file) => existsSync(file));
const ICONS_SRCS = MARKET_ROOTS.map((root) => path.join(root, "icons")).filter((dir) => existsSync(dir));

const PRESETS_SKILLS = path.resolve(HERE, "..", "resources", "presets", "skills");
const ROOT_MANIFEST = path.resolve(HERE, "..", "resources", "presets", "manifest.json");
const PUBLIC_ICONS = path.resolve(HERE, "..", "..", "app", "public", "skill-icons");
const MANIFEST_ONLY = process.argv.includes("--manifest-only");
const PRESERVED_UNPUBLISHED_SKILL_IDS = new Set(preservedUnpublishedSkillIds(
  REQUIRED_SYSTEM_SKILL_IDS,
  LEGACY_MOBILEWORK_SKILL_CREATOR_SKILL_IDS,
));
const LOCAL_SKILL_SOURCES = [
  {
    id: "xlsx",
    src: path.join(HOME_DIR, ".agents", "skills", "xlsx"),
    name: "Excel / XLSX 表格处理",
    category: "文档生成",
    description: "读取、创建、编辑、格式化和校验 XLSX、CSV、TSV 等表格文件。",
  },
  {
    id: "docx",
    src: path.join(HOME_DIR, ".agents", "skills", "docx"),
    name: "Word / DOCX 文档处理",
    category: "文档生成",
    description: "读取、创建、编辑和校验 Word DOCX 文档，支持目录、页眉页脚、批注和修订。",
  },
  {
    id: "doc-coauthoring",
    src: path.join(HOME_DIR, ".agents", "skills", "doc-coauthoring"),
    name: "文档协同写作",
    category: "办公协同",
    description: "按上下文收集、结构打磨和读者测试流程协同起草方案、规范和正式文档。",
  },
  {
    id: "pdf",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-primary-runtime", "pdf", "26.623.12021", "skills", "pdf"),
    name: "PDF 文件处理",
    category: "文档生成",
    description: "读取、创建、渲染、检查和验证 PDF 文件，适合版式敏感的材料处理。",
  },
  {
    id: "pptx",
    src: path.join(HOME_DIR, ".agents", "skills", "pptx"),
    name: "PPTX 演示文稿处理",
    category: "文档生成",
    description: "读取、创建、编辑和视觉校验 PPTX 演示文稿、模板、版式和备注。",
  },
  {
    id: "gsap",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-curated-remote", "hyperframes", "0.1.2", "skills", "gsap"),
  },
  {
    id: "hyperframes",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-curated-remote", "hyperframes", "0.1.2", "skills", "hyperframes"),
  },
  {
    id: "hyperframes-cli",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-curated-remote", "hyperframes", "0.1.2", "skills", "hyperframes-cli"),
  },
  {
    id: "hyperframes-registry",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-curated-remote", "hyperframes", "0.1.2", "skills", "hyperframes-registry"),
  },
  {
    id: "website-to-hyperframes",
    src: path.join(HOME_DIR, ".codex", "plugins", "cache", "openai-curated-remote", "hyperframes", "0.1.2", "skills", "website-to-hyperframes"),
  },
  {
    id: "anysign-flow",
    src: path.join(HOME_DIR, "work", "projects", "mobileWork", "external", "skills", "5G随e签", "anysign-flow"),
  },
  {
    id: "cmcc-ppt-builder",
    src: path.join(HOME_DIR, ".agents", "skills", "cmcc-ppt-builder"),
  },
  {
    id: "cmcc-wechat-article-writer",
    src: path.join(HOME_DIR, ".agents", "skills", "cmcc-wechat-article-writer"),
  },
  {
    id: "chinese-official-writing",
    srcCandidates: [
      path.join("/tmp", "mobilework-skillhub-fetch", "chinese-official-writing"),
      path.join(HOME_DIR, "MobileWork", ".opencode", "skills", "chinese-official-writing"),
    ],
  },
  {
    id: "ai-ppt-generation",
    src: path.join(HOME_DIR, "Work", "MobileWork", "ai-ppt-generation"),
    name: "AI PPT",
    category: "内容创作",
    description: "用 6 个预设模板从 PDF/Word/PPTX/Excel/HTML/图片/一句话生成 SVG→可编辑 PPTX。触发词：SVG PPT、生成PPT、svg to pptx、Mobile Work PPT、ai-ppt-generation",
  },
];

/** Read a single scalar from a `---`-delimited YAML frontmatter block. */
function frontmatterScalar(text, key) {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return "";
  const re = new RegExp(`^${key}:\\s*(.*)$`, "m");
  const m = fm[1].match(re);
  return m ? m[1].trim().replace(/^['"]|['"]$/g, "") : "";
}

/** Parse `allowed-tools: A, B, C` into a lowercased, trimmed string array. */
function parseAllowedTools(text) {
  const raw = frontmatterScalar(text, "allowed-tools");
  if (!raw) return [];
  return raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function hashString(value) {
  let hash = 0;
  for (const char of value) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash;
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "\"":
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}

function fallbackIconFile(id) {
  return `${id.replace(/[^a-z0-9_-]/gi, "-")}.svg`;
}

function fallbackIconSvg(id, name, category) {
  const palettes = [
    ["#0f766e", "#14b8a6"],
    ["#1d4ed8", "#60a5fa"],
    ["#7c3aed", "#a78bfa"],
    ["#be123c", "#fb7185"],
    ["#b45309", "#f59e0b"],
    ["#047857", "#34d399"],
    ["#4338ca", "#818cf8"],
    ["#0f172a", "#64748b"],
  ];
  const [start, end] = palettes[hashString(id) % palettes.length];
  const initials = id
    .split(/[-_]+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const label = escapeXml(initials || "MW");
  const title = escapeXml(`${name || id} ${category || ""}`.trim());

  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256" role="img" aria-label="${title}">
  <defs>
    <linearGradient id="g" x1="42" y1="24" x2="214" y2="232" gradientUnits="userSpaceOnUse">
      <stop stop-color="${start}"/>
      <stop offset="1" stop-color="${end}"/>
    </linearGradient>
  </defs>
  <rect width="256" height="256" rx="56" fill="url(#g)"/>
  <path d="M64 78h128a16 16 0 0 1 16 16v72a16 16 0 0 1-16 16H64a16 16 0 0 1-16-16V94a16 16 0 0 1 16-16Z" fill="rgba(255,255,255,.18)"/>
  <path d="M78 104h100M78 128h74M78 152h54" stroke="white" stroke-width="12" stroke-linecap="round" opacity=".7"/>
  <text x="128" y="210" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="48" font-weight="700" fill="white">${label}</text>
</svg>
`;
}

async function normalizeTextFiles(root) {
  const textExtensions = new Set([
    ".bash",
    ".cjs",
    ".css",
    ".html",
    ".js",
    ".json",
    ".jsonl",
    ".jsx",
    ".md",
    ".mjs",
    ".ps1",
    ".py",
    ".sh",
    ".svg",
    ".toml",
    ".ts",
    ".tsx",
    ".txt",
    ".xml",
    ".xsd",
    ".yaml",
    ".yml",
    ".zsh",
  ]);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await normalizeTextFiles(file);
      continue;
    }
    if (!textExtensions.has(path.extname(entry.name))) continue;
    const content = await readFile(file, "utf8");
    const normalized = content.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n+$/g, "\n");
    if (normalized !== content) await writeFile(file, normalized, "utf8");
  }
}

async function readJsonSafe(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function loadAllowedSkills() {
  const allowlist = await readJsonSafe(P0_ALLOWLIST);
  return (Array.isArray(allowlist?.skills) ? allowlist.skills : []).filter((item) => item.id);
}

async function main() {
  const existing = (await readJsonSafe(ROOT_MANIFEST)) ?? {};
  const allowedSkills = await loadAllowedSkills();
  if (MANIFEST_ONLY) {
    const manifest = {
      ...existing,
      skills: manifestOnlyPresetSkills(
        Array.isArray(existing.skills) ? existing.skills : [],
        allowedSkills,
      ),
    };
    await writeFile(ROOT_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(`[build-skill-presets] updated ${manifest.skills.length} manifest skill entries (manifest only)`);
    return;
  }
  if (SOURCE_SKILL_ROOTS.length === 0) {
    console.error(`[build-skill-presets] no skill sources found: ${MARKET_ROOT_CANDIDATES.join(", ")}`);
    process.exit(1);
  }

  // 1. Index marketplace.json by `source` (== folder name, 1:1 with folders).
  const existingSkillById = new Map(
    (Array.isArray(existing.skills) ? existing.skills : []).map((skill) => [skill.id, skill]),
  );
  const allowedSkillIds = new Set(allowedSkills.map((item) => item.id));
  const allowedSkillById = new Map(allowedSkills.map((item) => [item.id, item]));
  const allowedOrder = new Map(allowedSkills.map((item, index) => [item.id, index]));
  const marketBySource = new Map();
  for (const file of MARKETPLACE_JSONS) {
    const marketplace = await readJsonSafe(file);
    for (const s of Array.isArray(marketplace?.skills) ? marketplace.skills : []) {
      if (s?.source && !marketBySource.has(s.source)) marketBySource.set(s.source, s);
    }
  }

  // 2. Index the icons dir by basename → actual filename (mixed svg/png).
  const iconByBase = new Map();
  for (const iconRoot of ICONS_SRCS) {
    for (const file of await readdir(iconRoot)) {
      const base = file.replace(/\.[^.]+$/, "");
      if (!iconByBase.has(base)) iconByBase.set(base, { file, iconRoot });
    }
  }

  if (!MANIFEST_ONLY) {
    await mkdir(PRESETS_SKILLS, { recursive: true });
    await mkdir(PUBLIC_ICONS, { recursive: true });
    for (const entry of await readdir(PRESETS_SKILLS, { withFileTypes: true })) {
      if (shouldRemovePresetSkillDirectory(
        entry,
        allowedSkillIds,
        PRESERVED_UNPUBLISHED_SKILL_IDS,
      )) {
        await rm(path.join(PRESETS_SKILLS, entry.name), { recursive: true, force: true });
      }
    }
  }

  const sourceByName = new Map();
  for (const sourceRoot of SOURCE_SKILL_ROOTS) {
    const entries = await readdir(sourceRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || sourceByName.has(entry.name)) continue;
      sourceByName.set(entry.name, { source: entry.name, src: path.join(sourceRoot, entry.name), local: null });
    }
  }
  const sources = [...sourceByName.values()].sort((a, b) => a.source.localeCompare(b.source));
  for (const local of LOCAL_SKILL_SOURCES) {
    const localSrc = (local.srcCandidates ?? [local.src]).find((src) => existsSync(path.join(src, "SKILL.md")));
    if (localSrc) {
      const existingIndex = sources.findIndex((item) => item.source === local.id);
      if (existingIndex >= 0) sources.splice(existingIndex, 1);
      sources.push({ source: local.id, src: localSrc, local });
    }
  }

  const skills = [];
  const seenIds = new Set();
  let iconCount = 0;
  let generatedIconCount = 0;

  for (const { source, src, local } of sources) {
    const skillMdPath = path.join(src, "SKILL.md");
    if (!existsSync(skillMdPath)) {
      console.warn(`[build-skill-presets] skip ${source}: no SKILL.md`);
      continue;
    }

    const md = await readFile(skillMdPath, "utf8");
    const meta = (await readJsonSafe(path.join(src, "_skillhub_meta.json"))) ?? {};
    const market = marketBySource.get(source);

    const id = (local?.id || meta.slug || source).trim();
    if (!allowedSkillIds.has(id)) continue;
    const allowed = allowedSkillById.get(id);
    if (
      ["internal-zip", "external-zip"].includes(allowed?.bundleSource) &&
      existsSync(path.join(PRESETS_SKILLS, allowed.dir || allowed.id, "SKILL.md"))
    ) {
      continue;
    }

    if (seenIds.has(id)) {
      console.error(`[build-skill-presets] duplicate skill id: ${id} (source ${source})`);
      process.exit(1);
    }
    seenIds.add(id);

    // Copy the whole skill folder (multi-file fidelity), excluding the internal
    // _skillhub_meta.json which the engine does not need.
    const dst = path.join(PRESETS_SKILLS, source);
    if (!MANIFEST_ONLY) {
      await cp(src, dst, {
        recursive: true,
        force: true,
        filter: (s) => {
          const basename = path.basename(s);
          return !["_skillhub_meta.json", "_meta.json", ".env", "__pycache__", ".DS_Store"].includes(basename);
        },
      });
      await normalizeTextFiles(dst);
    }

    const fmName = frontmatterScalar(md, "name");
    const fmDescription = frontmatterScalar(md, "description_zh") || frontmatterScalar(md, "description");
    const name = allowed?.name || local?.name || market?.name || fmName || source;
    const category = allowed?.category || local?.category || market?.tags_zh?.[0] || "效率工具";
    const description = allowed?.description || local?.description || market?.description_zh || fmDescription || "";

    // Resolve an icon: prefer iconSource basename, fall back to the folder name,
    // then create a deterministic SVG fallback so every store card has artwork.
    const iconBase = (meta.iconSource || "").trim() || source;
    const iconMatch = iconByBase.get(iconBase) || iconByBase.get(source);
    let iconFile = iconMatch?.file || "";
    if (iconMatch) {
      if (!MANIFEST_ONLY) await cp(path.join(iconMatch.iconRoot, iconFile), path.join(PUBLIC_ICONS, iconFile));
      iconCount += 1;
    } else {
      iconFile = fallbackIconFile(id);
      if (!MANIFEST_ONLY) {
        await writeFile(path.join(PUBLIC_ICONS, iconFile), fallbackIconSvg(id, name, category), "utf8");
      }
      generatedIconCount += 1;
    }

    skills.push({
      id,
      name,
      category,
      description,
      trustLevel: "official",
      allowedTools: parseAllowedTools(md),
      packaged: true,
      dir: source,
      icon: iconFile,
      ...(allowed && Object.hasOwn(allowed, "defaultEnabled") ? { defaultEnabled: Boolean(allowed.defaultEnabled) } : {}),
    });
  }

  const missingAllowedSkills = [];
  for (const allowed of allowedSkills) {
    if (seenIds.has(allowed.id)) continue;
    const existingSkill = existingSkillById.get(allowed.id);
    const existingPublicSkill = publicPresetSkill(existingSkill);
    const dir = existingSkill?.dir || allowed.dir || allowed.id;
    const packagedSkillPath = path.join(PRESETS_SKILLS, dir, "SKILL.md");
    if (existsSync(packagedSkillPath)) {
      const md = await readFile(packagedSkillPath, "utf8");
      const fmName = frontmatterScalar(md, "name");
      const fmDescription = frontmatterScalar(md, "description_zh") || frontmatterScalar(md, "description");
      const name = allowed.name || existingSkill?.name || fmName || allowed.id;
      const category = allowed.category || existingSkill?.category || "效率工具";
      const description = allowed.description || existingSkill?.description || fmDescription || "";
      let icon = existingSkill?.icon || "";
      if (!icon) {
        icon = fallbackIconFile(allowed.id);
        if (!MANIFEST_ONLY) {
          await writeFile(
            path.join(PUBLIC_ICONS, icon),
            fallbackIconSvg(allowed.id, name, category),
            "utf8",
          );
        }
        generatedIconCount += 1;
      }
      skills.push({
        ...existingPublicSkill,
        id: allowed.id,
        name,
        category,
        description,
        trustLevel: existingSkill?.trustLevel || "official",
        allowedTools: existingSkill?.allowedTools || parseAllowedTools(md),
        packaged: true,
        dir,
        icon,
        ...(Object.hasOwn(allowed, "defaultEnabled") ? { defaultEnabled: Boolean(allowed.defaultEnabled) } : {}),
      });
      seenIds.add(allowed.id);
      continue;
    }
    missingAllowedSkills.push(allowed.id);
  }
  if (missingAllowedSkills.length > 0) {
    console.error(`[build-skill-presets] missing allowed skill sources: ${missingAllowedSkills.join(", ")}`);
    process.exit(1);
  }
  skills.sort((a, b) => {
    const ai = allowedOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const bi = allowedOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi || a.id.localeCompare(b.id);
  });
  const internalSkills = [];
  for (const id of REQUIRED_SYSTEM_SKILL_IDS) {
    const existingSkill = existingSkillById.get(id);
    const dir = existingSkill?.dir || id;
    if (!existingSkill || !existsSync(path.join(PRESETS_SKILLS, dir, "SKILL.md"))) {
      console.error(`[build-skill-presets] missing internal skill package: ${id}`);
      process.exit(1);
    }
    internalSkills.push({ ...existingSkill, internal: true, requiredAtStartup: true });
  }

  // 3. Merge into the existing manifest: replace skills, preserve agents/mcp.
  const manifest = {
    version: existing.version ?? 1,
    skills: [...skills, ...internalSkills],
    agents: Array.isArray(existing.agents) ? existing.agents : [],
    mcp: Array.isArray(existing.mcp) ? existing.mcp : [],
  };
  await writeFile(ROOT_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  console.log(`[build-skill-presets] wrote ${skills.length} skills to ${PRESETS_SKILLS}${MANIFEST_ONLY ? " (manifest only)" : ""}`);
  console.log(`[build-skill-presets] resolved ${iconCount} icons to ${PUBLIC_ICONS}${MANIFEST_ONLY ? " (manifest only)" : ""}`);
  console.log(`[build-skill-presets] generated ${generatedIconCount} fallback icons${MANIFEST_ONLY ? " (manifest only)" : ""}`);
  const byCat = {};
  for (const s of skills) byCat[s.category] = (byCat[s.category] ?? 0) + 1;
  console.log(`[build-skill-presets] categories (${Object.keys(byCat).length}): ${JSON.stringify(byCat)}`);

  if (!MANIFEST_ONLY && existsSync(PUBLIC_ICONS)) {
    const referencedIcons = new Set(skills.map((skill) => skill.icon).filter(Boolean));
    for (const file of await readdir(PUBLIC_ICONS)) {
      if (!referencedIcons.has(file)) await rm(path.join(PUBLIC_ICONS, file), { force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
