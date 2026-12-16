import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { NPMMIRROR_REGISTRY } from "./constants.mjs";

function isAlreadyExistsError(error) {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

/**
 * Ensure opencode's config directory has a registry mirror without replacing a
 * user-managed `.npmrc`. The exclusive write also preserves it under races.
 */
export async function ensureOpencodeRegistryConfig(dir) {
  const target = String(dir ?? "").trim();
  if (!target) {
    return { ok: false, created: false, diagnostic: "dir is required" };
  }

  try {
    await mkdir(target, { recursive: true });
    try {
      await writeFile(
        path.join(target, ".npmrc"),
        `registry=${NPMMIRROR_REGISTRY}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      return { ok: true, created: true };
    } catch (error) {
      if (isAlreadyExistsError(error)) return { ok: true, created: false };
      throw error;
    }
  } catch (error) {
    return {
      ok: false,
      created: false,
      diagnostic: `opencode registry config failed for ${target}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}
