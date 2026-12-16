// One-shot generator: bundle converted joinai expert-team packages into
// MobileWork installer presets and emit a teams manifest.
//
// Source: sibling expert package roots under ../../experts and ../../internal.
// Output (committed to the repo, shipped via electron-builder extraResources):
//   apps/desktop/resources/presets/teams/<slug>/  - copied package
//   apps/desktop/resources/presets/teams/manifest.json - card metadata
//
// Run: node apps/desktop/scripts/build-team-presets.mjs

import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classificationFor,
  loadSceneClassification,
} from "./scene-classification.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const SOURCE_ROOT_CANDIDATES = [
  path.resolve(REPO_ROOT, "..", "..", "experts", "WorkBuddy2MobileWorkAgent"),
  path.resolve(REPO_ROOT, "..", "..", "internal", "experts", "WorkBuddy2MobileWorkAgent"),
  path.resolve(REPO_ROOT, "..", "..", "internal", "experts"),
];
const PRESETS_TEAMS = path.resolve(HERE, "..", "resources", "presets", "teams");
const P0_ALLOWLIST = path.resolve(HERE, "..", "resources", "presets", "p0-allowlist.json");
const MANIFEST_ONLY = process.argv.includes("--manifest-only");
const PRESERVED_TEAM_IDS = ["bid-expert-team"];

function resolveExistingDirs(candidates) {
  return candidates.filter((dir) => existsSync(dir));
}

const SOURCE_ROOTS = resolveExistingDirs(SOURCE_ROOT_CANDIDATES);

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function preserveTeamPackages() {
  if (MANIFEST_ONLY) {
    return {
      tempRoot: null,
      packages: PRESERVED_TEAM_IDS
        .map((slug) => ({ slug, src: path.join(PRESETS_TEAMS, slug) }))
        .filter((entry) => existsSync(path.join(entry.src, "expert.json"))),
    };
  }

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mobilework-preserved-teams-"));
  const packages = [];
  for (const slug of PRESERVED_TEAM_IDS) {
    const src = path.join(PRESETS_TEAMS, slug);
    if (!existsSync(path.join(src, "expert.json"))) continue;
    const dst = path.join(tempRoot, slug);
    await cp(src, dst, { recursive: true, force: true, filter: copyFilter });
    packages.push({ slug, src: dst });
  }
  return { tempRoot, packages };
}

async function cleanupPreservedTeamPackages(preservedPresets) {
  if (preservedPresets.tempRoot) await rm(preservedPresets.tempRoot, { recursive: true, force: true });
}

async function loadP0Allowlist() {
  const allowlist = await readJson(P0_ALLOWLIST);
  const teamOrder = [];
  for (const item of Array.isArray(allowlist.teams) ? allowlist.teams : []) {
    const slug = item.slug;
    if (slug && !teamOrder.includes(slug)) teamOrder.push(slug);
  }
  return {
    teams: new Set(teamOrder),
    teamOrder,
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
  return !parts.includes("dist") && !parts.includes("node_modules") && path.basename(from) !== ".DS_Store";
}

function titleFor(agent) {
  const display = agent?.display_name || agent?.name || agent?.id || "";
  const profession = agent?.profession || "";
  if (display && profession && display !== profession) return `${display} · ${profession}`;
  return display || profession;
}

async function main() {
  if (SOURCE_ROOTS.length === 0) {
    console.error(`[build-team-presets] source not found: ${SOURCE_ROOT_CANDIDATES.join(", ")}`);
    process.exit(1);
  }

  const preservedPresets = await preserveTeamPackages();

  if (!MANIFEST_ONLY) {
    await rm(PRESETS_TEAMS, { recursive: true, force: true });
    await mkdir(PRESETS_TEAMS, { recursive: true });
  }

  const allowed = await loadP0Allowlist();
  const packageById = new Map();
  const expectedClassificationKeys = new Set([...allowed.teams].map((slug) => `team:${slug}`));
  for (const sourceRoot of SOURCE_ROOTS) {
    const entries = await readdir(sourceRoot, { withFileTypes: true });
    const packageDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const slug of packageDirs) {
      const src = path.join(sourceRoot, slug);
      const manifestPath = path.join(src, "expert.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = await readJson(manifestPath);
      if (manifest.type !== "team") continue;
      const id = manifest.slug || slug;
      if (!allowed.teams.has(id) || packageById.has(id)) continue;
      packageById.set(id, { slug, src, manifest, id });
    }
  }
  for (const { slug, src } of preservedPresets.packages) {
    const manifestPath = path.join(src, "expert.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = await readJson(manifestPath);
    if (manifest.type !== "team") continue;
    const id = manifest.slug || slug;
    if (!allowed.teams.has(id) || packageById.has(id)) continue;
    packageById.set(id, { slug: id, src, manifest, id });
  }
  if (MANIFEST_ONLY) {
    for (const id of allowed.teamOrder) {
      if (packageById.has(id)) continue;
      const src = path.join(PRESETS_TEAMS, id);
      const manifestPath = path.join(src, "expert.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = await readJson(manifestPath);
      if (manifest.type !== "team") continue;
      packageById.set(id, { slug: id, src, manifest, id });
    }
  }
  const packages = allowed.teamOrder.map((id) => packageById.get(id)).filter(Boolean);
  const missingPackages = allowed.teamOrder.filter((id) => !packageById.has(id));
  if (missingPackages.length > 0) {
    throw new Error(`[build-team-presets] missing allowed team source packages: ${missingPackages.join(", ")}`);
  }
  const sceneClassification = await loadSceneClassification();
  for (const key of expectedClassificationKeys) {
    if (!sceneClassification.items[key]) throw new Error(`[scene-classification] missing item: ${key}`);
  }

  const teams = [];
  for (const { slug, src, manifest, id } of packages) {
    if (manifest.type !== "team") continue;

    const dst = path.join(PRESETS_TEAMS, slug);
    if (!MANIFEST_ONLY) await cp(src, dst, { recursive: true, force: true, filter: copyFilter });
    const packageRoot = MANIFEST_ONLY && !existsSync(dst) ? src : dst;

    const subagents = Array.isArray(manifest.subagents)
      ? manifest.subagents.map((agent) => ({
          id: agent.id,
          title: titleFor(agent) || agent.id,
          name: agent.name || agent.display_name || "",
          profession: agent.profession || "",
          avatar: agent.avatar || agent.avatar_url || `avatars/${agent.id}.png`,
        }))
      : [];
    const agentCount = await countDir(path.join(packageRoot, ".opencode", "agents"));
    const skillCount = await countDir(path.join(packageRoot, ".opencode", "skills"));

    teams.push({
      slug: id,
      name: manifest.name || slug,
      summary: manifest.display_description || manifest.description || manifest.summary || "",
      defaultPrompt: manifest.default_prompt || manifest.quick_prompts?.[0] || "",
      quickPrompts: Array.isArray(manifest.quick_prompts) ? manifest.quick_prompts : [],
      tags: Array.isArray(manifest.tags) ? manifest.tags : [],
      language: manifest.language || "zh",
      avatar: manifest.avatar_url || "",
      classification: classificationFor(sceneClassification, "team", id),
      primaryAgentId: manifest.primary_agent?.id || "",
      primaryTitle: titleFor(manifest.primary_agent),
      primaryMember: manifest.primary_agent
        ? {
            id: manifest.primary_agent.id || "",
            title: titleFor(manifest.primary_agent),
            name: manifest.primary_agent.name || manifest.primary_agent.display_name || "",
            profession: manifest.primary_agent.profession || "",
            avatar: manifest.primary_agent.avatar || manifest.primary_agent.avatar_url || manifest.avatar_url || "",
          }
        : undefined,
      subagents,
      memberCount: Math.max(1 + subagents.length, agentCount),
      agentCount,
      skillCount,
    });
    console.log(`[build-team-presets] ${slug}: primary=${manifest.primary_agent?.id || ""} subs=${subagents.length} agents=${agentCount} skills=${skillCount}`);
  }

  await writeFile(
    path.join(PRESETS_TEAMS, "manifest.json"),
    `${JSON.stringify({ version: 1, teams }, null, 2)}\n`,
    "utf8",
  );
  console.log(`[build-team-presets] wrote ${teams.length} teams to ${PRESETS_TEAMS}${MANIFEST_ONLY ? " (manifest only)" : ""}`);
  await cleanupPreservedTeamPackages(preservedPresets);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
