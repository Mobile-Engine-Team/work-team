import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import path from "node:path";
import { SKILL_NAME_PATTERN } from "@openwork/types/skill-metadata";

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Upgrade-only input, never consulted by mobilework_auth_request. Retire the
// old file after the canonical settings are saved so later user edits win.
export function createLegacySkillAuthSettingsMigration(writeJson) {
  const migrations = new Map();
  return async function migrate(accountId, registryPath) {
    if (migrations.has(registryPath)) return migrations.get(registryPath);
    const operation = (async () => {
      const catalogPath = path.join(path.dirname(registryPath), "auth-catalog.json");
      let catalog;
      try {
        catalog = JSON.parse(await readFile(catalogPath, "utf8"));
      } catch (error) {
        if (error?.code === "ENOENT") return;
        // A broken retired catalog must not block normal Skill settings.
        console.warn("[skills] Cannot migrate retired auth settings", { code: error?.code ?? "invalid_json" });
        return;
      }
      if (!isRecord(catalog) || catalog.schemaVersion !== 1 || catalog.accountId !== accountId || !isRecord(catalog.skills)) {
        console.warn("[skills] Ignoring invalid retired auth settings");
        return;
      }
      let registry = {};
      try {
        registry = JSON.parse(await readFile(registryPath, "utf8"));
        if (!isRecord(registry)) throw new Error("Invalid Skill settings");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      let changed = false;
      for (const [id, entry] of Object.entries(catalog.skills)) {
        if (!SKILL_NAME_PATTERN.test(id) || !isRecord(entry) || entry.enabled !== false) continue;
        const current = registry[id];
        // The normal Skill setting is authoritative when explicitly present.
        if (isRecord(current) && typeof current.enabled === "boolean") continue;
        registry[id] = { ...(isRecord(current) ? current : {}), enabled: false };
        changed = true;
      }
      if (changed) await writeJson(registryPath, registry);
      await rename(catalogPath, path.join(path.dirname(registryPath), `auth-catalog.retired-${randomUUID()}.json`));
    })();
    migrations.set(registryPath, operation);
    try {
      await operation;
    } catch (error) {
      migrations.delete(registryPath);
      throw error;
    }
  };
}
