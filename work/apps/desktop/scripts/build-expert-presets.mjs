// One-shot generator: bundle converted joinai expert packages into MobileWork
// installer presets and emit an experts manifest.
//
// Sources:
//   ../experts/<slug>/, first-party expert packages in this repository
// Output (committed to the repo, shipped via electron-builder extraResources):
//   apps/desktop/resources/presets/experts/<slug>/  - copied package
//   apps/desktop/resources/presets/experts/manifest.json - card metadata
//
// Run: node apps/desktop/scripts/build-expert-presets.mjs

import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertClassificationInventory,
  classificationFor,
  loadSceneClassification,
} from "./scene-classification.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT_CANDIDATES = [
  path.resolve(HERE, "..", "experts"),
];
const PRESETS_EXPERTS = path.resolve(HERE, "..", "resources", "presets", "experts");
const P0_ALLOWLIST = path.resolve(HERE, "..", "resources", "presets", "p0-allowlist.json");
const MANIFEST_ONLY = process.argv.includes("--manifest-only");
const INTERNAL_EXPERT_IDS = [];

function resolveExistingDirs(candidates) {
  return candidates.filter((dir) => existsSync(dir));
}

const SOURCE_ROOTS = [
  ...resolveExistingDirs(SOURCE_ROOT_CANDIDATES),
];

function categoryFromManifest(manifest) {
  const id = String(manifest.category_id ?? "").toLowerCase();
  if (id.includes("engineering")) return "engineering";
  if (id.includes("marketing") || id.includes("growth")) return "marketing";
  if (id.includes("finance") || id.includes("investment")) return "finance";
  if (id.includes("legal") || id.includes("compliance")) return "legal";
  if (id.includes("quality") || id.includes("test")) return "testing";
  if (id.includes("design")) return "design";
  if (id.includes("hr")) return "hr";
  if (id.includes("sales")) return "sales";
  if (id.includes("product")) return "product";
  if (id.includes("project")) return "project";
  if (id.includes("data")) return "data";
  if (id.includes("government")) return "government";
  if (id.includes("health")) return "healthcare";
  if (id.includes("supply")) return "supply";
  return "other";
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function loadP0Allowlist() {
  const allowlist = await readJson(P0_ALLOWLIST);
  const expertEntries = Array.isArray(allowlist.experts) ? allowlist.experts : [];
  const expertIds = expertEntries.map((item) => item.id).filter(Boolean);
  const teamIds = (Array.isArray(allowlist.teams) ? allowlist.teams : []).map((item) => item.slug).filter(Boolean);
  return {
    expertIds,
    teamIds,
    experts: new Set(expertIds),
    teams: new Set(teamIds),
  };
}

async function countDir(dir) {
  try {
    return (await readdir(dir)).length;
  } catch {
    return 0;
  }
}

function copyFilter(from) {
  const parts = from.split(path.sep);
  const basename = parts.at(-1);
  const parent = parts.at(-2);
  const opencodeRootArtifact = parent === ".opencode" && (basename === ".gitignore" || basename === "package.json");
  return (
    !parts.includes("dist") &&
    !parts.includes("node_modules") &&
    basename !== ".env" &&
    basename !== ".DS_Store" &&
    basename !== "package-lock.json" &&
    basename !== "Codex Computer Use.app" &&
    !opencodeRootArtifact
  );
}

async function loadPreservedExpertCards(allowed) {
  const manifest = await readJson(path.join(PRESETS_EXPERTS, "manifest.json"));
  const cardIds = new Set([...allowed.expertIds, ...INTERNAL_EXPERT_IDS]);
  const cards = new Map(
    manifest.experts
      .filter((entry) => cardIds.has(entry.id))
      .map((entry) => [entry.id, entry]),
  );
  const missing = INTERNAL_EXPERT_IDS.filter((id) => !cards.has(id));
  if (missing.length > 0) {
    throw new Error(`[build-expert-presets] missing internal expert manifest entries: ${missing.join(", ")}`);
  }
  return cards;
}

async function preserveExpertPackages(preservedSlugs, requiredSlugs) {
  if (MANIFEST_ONLY) return { tempRoot: null, packages: [] };

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mobilework-preserved-experts-"));
  const required = new Set(requiredSlugs);
  const packages = [];
  for (const slug of preservedSlugs) {
    const src = path.join(PRESETS_EXPERTS, slug);
    if (!existsSync(path.join(src, "expert.json"))) {
      if (required.has(slug)) {
        throw new Error(`[build-expert-presets] missing preserved expert preset before rebuild: ${slug}`);
      }
      continue;
    }

    const dst = path.join(tempRoot, slug);
    await cp(src, dst, { recursive: true, force: true, filter: copyFilter });
    packages.push({ slug, src: dst });
  }
  return { tempRoot, packages };
}

async function cleanupPreservedExpertPackages(preservedPresets) {
  if (preservedPresets.tempRoot) await rm(preservedPresets.tempRoot, { recursive: true, force: true });
}

async function main() {
  if (SOURCE_ROOTS.length === 0) {
    console.error(`[build-expert-presets] source not found: ${SOURCE_ROOT_CANDIDATES.join(", ")}`);
    process.exit(1);
  }

  const allowed = await loadP0Allowlist();
  const preservedSlugs = [...new Set([...INTERNAL_EXPERT_IDS, ...allowed.expertIds])];
  const preservedExpertCards = await loadPreservedExpertCards(allowed);
  const preservedPresets = await preserveExpertPackages(preservedSlugs, INTERNAL_EXPERT_IDS);

  if (!MANIFEST_ONLY) {
    await rm(PRESETS_EXPERTS, { recursive: true, force: true });
    await mkdir(PRESETS_EXPERTS, { recursive: true });
  }

  const packagesById = new Map();
  const expectedClassificationKeys = new Set([
    ...allowed.expertIds.map((id) => `expert:${id}`),
    ...allowed.teamIds.map((slug) => `team:${slug}`),
  ]);
  for (const sourceRoot of SOURCE_ROOTS) {
    const rootManifestPath = path.join(sourceRoot, "expert.json");
    const packageEntries = existsSync(rootManifestPath)
      ? [{ slug: path.basename(sourceRoot), src: sourceRoot }]
      : (await readdir(sourceRoot, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => ({ slug: e.name, src: path.join(sourceRoot, e.name) }))
          .sort((a, b) => a.slug.localeCompare(b.slug));
    for (const { slug, src } of packageEntries) {
      const manifestPath = path.join(src, "expert.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = await readJson(manifestPath);
      if (manifest.type !== "expert") continue;
      const id = manifest.slug || slug;
      if (!allowed.experts.has(id)) continue;
      if (!packagesById.has(id)) packagesById.set(id, { slug: id, src, manifest, id });
    }
  }
  const sceneClassification = await loadSceneClassification();
  assertClassificationInventory(sceneClassification, expectedClassificationKeys);

  const experts = [];
  for (const id of allowed.expertIds) {
    const packageEntry = packagesById.get(id);
    if (!packageEntry) {
      const card = preservedExpertCards.get(id);
      const preserved = preservedPresets.packages.find((entry) => entry.slug === id);
      const dst = path.join(PRESETS_EXPERTS, id);
      if (card && (MANIFEST_ONLY || preserved)) {
        if (!MANIFEST_ONLY) await cp(preserved.src, dst, { recursive: true, force: true, filter: copyFilter });
        experts.push({
          ...card,
          classification: classificationFor(sceneClassification, "expert", id),
        });
        continue;
      }
      continue;
    }

    const { slug, src, manifest } = packageEntry;
    if (manifest.type !== "expert") continue;

    const dst = path.join(PRESETS_EXPERTS, slug);
    if (!MANIFEST_ONLY) await cp(src, dst, { recursive: true, force: true, filter: copyFilter });

    const agentId = manifest.agent?.id || slug;
    const avatar = manifest.avatar_url || "";
    experts.push({
      id,
      name: manifest.name || manifest.agent?.display_name || manifest.agent?.name || slug,
      subtitle: manifest.display_subtitle || manifest.subtitle || manifest.profession || manifest.agent?.profession || "",
      description: manifest.display_description || manifest.description || manifest.summary || "",
      defaultPrompt: manifest.default_prompt || manifest.quick_prompts?.[0] || "",
      quickPrompts: Array.isArray(manifest.quick_prompts) ? manifest.quick_prompts : [],
      tags: Array.isArray(manifest.tags) ? manifest.tags : [],
      category: categoryFromManifest(manifest),
      classification: classificationFor(sceneClassification, "expert", id),
      avatar,
      primaryAgentId: agentId,
      agentCount: await countDir(path.join(dst, ".opencode", "agents")),
      skillCount: await countDir(path.join(dst, ".opencode", "skills")),
    });
  }

  for (const { slug, src } of preservedPresets.packages.filter((entry) => INTERNAL_EXPERT_IDS.includes(entry.slug))) {
    const dst = path.join(PRESETS_EXPERTS, slug);
    await cp(src, dst, { recursive: true, force: true, filter: copyFilter });
  }

  for (const id of INTERNAL_EXPERT_IDS) {
    const card = preservedExpertCards.get(id);
    const dst = path.join(PRESETS_EXPERTS, id);
    experts.push({
      ...card,
      internal: true,
      agentCount: await countDir(path.join(dst, ".opencode", "agents")),
      skillCount: await countDir(path.join(dst, ".opencode", "skills")),
    });
  }
  await cleanupPreservedExpertPackages(preservedPresets);

  await writeFile(
    path.join(PRESETS_EXPERTS, "manifest.json"),
    `${JSON.stringify({ version: 1, experts }, null, 2)}\n`,
    "utf8",
  );

  console.log(`[build-expert-presets] wrote ${experts.length} experts to ${PRESETS_EXPERTS}${MANIFEST_ONLY ? " (manifest only)" : ""}`);
  const byCat = {};
  for (const e of experts) byCat[e.category] = (byCat[e.category] ?? 0) + 1;
  console.log(`[build-expert-presets] categories: ${Object.keys(byCat).length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
