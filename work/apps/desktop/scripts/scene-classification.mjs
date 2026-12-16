import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.resolve(HERE, "..", "resources", "presets", "scene-classification.json");
const VALID_SOURCES = new Set(["scene-list", "other"]);

function validSceneSet(taxonomy) {
  const valid = new Set();
  for (const domain of taxonomy) {
    for (const subdomain of domain.subdomains ?? []) {
      for (const scene of subdomain.scenes ?? []) {
        valid.add(`${domain.domain}\u0000${subdomain.subdomain}\u0000${scene}`);
      }
    }
  }
  return valid;
}

function sceneKey(entry) {
  return `${entry.domain}\u0000${entry.subdomain}\u0000${entry.scene}`;
}

export async function loadSceneClassification(file = DEFAULT_FILE) {
  const classification = JSON.parse(await readFile(file, "utf8"));
  const taxonomy = Array.isArray(classification.taxonomy) ? classification.taxonomy : [];
  const items = classification.items && typeof classification.items === "object" ? classification.items : {};
  const validScenes = validSceneSet(taxonomy);

  for (const [key, entry] of Object.entries(items)) {
    if (!/^expert:[a-z0-9-]+$/.test(key) && !/^team:[a-z0-9-]+$/.test(key)) {
      throw new Error(`[scene-classification] invalid item key: ${key}`);
    }
    if (!entry || typeof entry !== "object") {
      throw new Error(`[scene-classification] invalid item value for ${key}`);
    }
    if (!VALID_SOURCES.has(entry.source)) {
      throw new Error(`[scene-classification] invalid source for ${key}: ${entry.source}`);
    }
    if (!validScenes.has(sceneKey(entry))) {
      throw new Error(`[scene-classification] target not in taxonomy for ${key}: ${entry.domain} / ${entry.subdomain} / ${entry.scene}`);
    }
    if (entry.source === "other" && (entry.domain !== "其他" || entry.subdomain !== "其他" || entry.scene !== "其他")) {
      throw new Error(`[scene-classification] other item must use 其他 / 其他 / 其他: ${key}`);
    }
  }

  return { taxonomy, items };
}

export function classificationFor(classification, kind, id) {
  const key = `${kind}:${id}`;
  const entry = classification.items[key];
  if (!entry) throw new Error(`[scene-classification] missing item: ${key}`);
  return entry;
}

export function assertClassificationInventory(classification, expectedKeys) {
  const actual = new Set(Object.keys(classification.items));
  for (const key of expectedKeys) {
    if (!actual.has(key)) throw new Error(`[scene-classification] missing item: ${key}`);
  }
  for (const key of actual) {
    if (!expectedKeys.has(key)) throw new Error(`[scene-classification] stale item: ${key}`);
  }
}
