import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * apps/server must stay loadable under plain Node, not just Bun: the desktop app
 * imports `dist/embedded.js` directly into Electron's main process
 * (apps/desktop/electron/runtime.mjs), which is the reason `serve-node.ts`
 * exists. A *static* `import ... from "bun:*"` anywhere in the runtime graph
 * makes the entire graph unloadable there with ERR_UNSUPPORTED_ESM_URL_SCHEME —
 * the module fails at link time, before any runtime guard can run.
 *
 * Lazy `await import("bun:sqlite")` behind a `process.versions.bun` check is
 * fine and is the established pattern (see runtime-opencode-config-store.ts,
 * openwork-workspace-config-store.ts); sqlite-db.ts uses lazy dynamic import.
 *
 * Regression guard for #706, which swapped better-sqlite3 for a static
 * `import { Database } from "bun:sqlite"` in sqlite-db.ts and left the
 * desktop app unable to start its embedded server.
 */

const srcRoot = dirname(fileURLToPath(import.meta.url));

// Test files run under `bun test` and may import bun: modules statically.
const isTestFile = (path: string) => /\.test\.tsx?$/.test(path);

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectSourceFiles(full));
      continue;
    }
    if (!/\.tsx?$/.test(entry) || isTestFile(entry)) continue;
    files.push(full);
  }
  return files;
}

// `import ... from "bun:x"` / `import "bun:x"` / `export ... from "bun:x"`,
// but NOT `await import("bun:x")`, which is the allowed lazy form.
const STATIC_BUN_IMPORT = /(?:^|\n)\s*(?:import|export)\b[^;\n]*?["']bun:[^"']+["']/g;

describe("node runtime boundary", () => {
  const files = collectSourceFiles(srcRoot);

  test("finds source files to scan", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  test("no runtime module statically imports a bun: builtin", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(STATIC_BUN_IMPORT)) {
        offenders.push(`${relative(srcRoot, file)}: ${match[0].trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
