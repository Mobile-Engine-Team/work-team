// One-shot generator: merge the curated MCP preset list into the installer
// preset manifest.
//
// Source (committed, self-contained — no sibling repo needed):
//   apps/desktop/resources/presets/mcp-presets.json — { version, mcp: [...] }
//     Each mcp entry is the card metadata + an opencode `server` template whose
//     url/headers/environment may contain {{key}} placeholders, plus a
//     `secrets` array declaring those keys and their preset default values.
//
// Output (committed, shipped via electron-builder extraResources):
//   apps/desktop/resources/presets/manifest.json — `mcp` section replaced with
//     the curated list; `skills` and `agents` sections preserved verbatim.
//
// The renderer resolves {{key}} placeholders against per-account overrides (or
// the preset defaults) at connect time, so manifest stays the single source of
// templates while keys remain editable.
//
// Run: node apps/desktop/scripts/build-mcp-presets.mjs

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRESETS_DIR = path.resolve(HERE, "..", "resources", "presets");
const MCP_PRESETS = path.join(PRESETS_DIR, "mcp-presets.json");
const ROOT_MANIFEST = path.join(PRESETS_DIR, "manifest.json");

async function readJsonSafe(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  if (!existsSync(MCP_PRESETS)) {
    console.error(`[build-mcp-presets] source not found: ${MCP_PRESETS}`);
    process.exit(1);
  }

  const source = await readJsonSafe(MCP_PRESETS);
  const mcp = Array.isArray(source?.mcp) ? source.mcp : null;
  if (!mcp) {
    console.error(`[build-mcp-presets] invalid mcp-presets.json (missing mcp array)`);
    process.exit(1);
  }

  // Assert unique ids — a dup would collide in the connector registry.
  const seen = new Set();
  for (const entry of mcp) {
    if (!entry?.id) {
      console.error(`[build-mcp-presets] entry missing id: ${JSON.stringify(entry)}`);
      process.exit(1);
    }
    if (seen.has(entry.id)) {
      console.error(`[build-mcp-presets] duplicate mcp id: ${entry.id}`);
      process.exit(1);
    }
    seen.add(entry.id);
  }

  // Preserve skills/agents, replace mcp.
  const existing = (await readJsonSafe(ROOT_MANIFEST)) ?? {};
  const manifest = {
    version: existing.version ?? source.version ?? 1,
    skills: Array.isArray(existing.skills) ? existing.skills : [],
    agents: Array.isArray(existing.agents) ? existing.agents : [],
    mcp,
  };
  await writeFile(ROOT_MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const withSecrets = mcp.filter((e) => Array.isArray(e.secrets) && e.secrets.length).length;
  console.log(`[build-mcp-presets] wrote ${mcp.length} mcp entries (${withSecrets} with secrets) to ${ROOT_MANIFEST}`);
  console.log(`[build-mcp-presets] preserved skills=${manifest.skills.length} agents=${manifest.agents.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
