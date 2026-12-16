import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { openworkPluginPath } from "./openwork-extensions-plugin-path.js";
import { withManagedBuiltinPlugins } from "./openwork-runtime-config.js";
import {
  mirroredPackagedPluginPath,
  setPackagedPluginMirrorDestForTests,
} from "./packaged-mobilecoder-plugins-mirror.js";

const roots: string[] = [];

afterEach(async () => {
  setPackagedPluginMirrorDestForTests(null);
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("Program Files plugin mirror", () => {
  test("non-Windows and non-Program-Files paths stay put", () => {
    const source = join("C:", "Program Files", "MobileWork", "resources", "mobilecoder-plugins", "maf-shield.js");
    expect(mirroredPackagedPluginPath(source, "linux")).toBe(source);
    expect(mirroredPackagedPluginPath(join("D:", "Software", "MobileWork", "resources", "mobilecoder-plugins", "maf-shield.js"), "win32")).toBe(
      join("D:", "Software", "MobileWork", "resources", "mobilecoder-plugins", "maf-shield.js"),
    );
  });

  test("Windows Program Files plugin file is copied and reused", async () => {
    const root = await mkdtemp(join(tmpdir(), "mw-plugin-mirror-"));
    roots.push(root);
    const sourceRoot = join(root, "Program Files", "MobileWork", "resources", "mobilecoder-plugins");
    const destRoot = join(root, "user", "mobilecoder-plugins");
    mkdirSync(sourceRoot, { recursive: true });
    writeFileSync(join(sourceRoot, "mobilework-skill-policy.js"), "export const skill = 1;\n", "utf8");
    setPackagedPluginMirrorDestForTests(destRoot);

    const sourceFile = join(sourceRoot, "mobilework-skill-policy.js");
    const mirrored = mirroredPackagedPluginPath(sourceFile, "win32");
    expect(mirrored).toBe(join(destRoot, "mobilework-skill-policy.js"));
    expect(readFileSync(mirrored, "utf8")).toBe("export const skill = 1;\n");

    const firstMtime = statSync(mirrored).mtimeMs;
    expect(mirroredPackagedPluginPath(sourceFile, "win32")).toBe(mirrored);
    expect(statSync(mirrored).mtimeMs).toBe(firstMtime);
  });

  test("packaged plugin path resolves to the mirror", async () => {
    const root = await mkdtemp(join(tmpdir(), "mw-plugin-path-"));
    roots.push(root);
    const resourcesPath = join(root, "Program Files", "MobileWork", "resources");
    const sourceRoot = join(resourcesPath, "mobilecoder-plugins");
    const destRoot = join(root, "mirror");
    mkdirSync(sourceRoot, { recursive: true });
    writeFileSync(join(sourceRoot, "mobilework-extensions-preview.js"), "preview\n", "utf8");
    const previousResourcesPath = process.resourcesPath;
    process.resourcesPath = resourcesPath;
    setPackagedPluginMirrorDestForTests(destRoot);
    try {
      const pluginPath = openworkPluginPath(
        "mobilework-extensions-preview",
        join(resourcesPath, "app.asar", "server", "dist"),
      );
      expect(pluginPath).toBe(join(destRoot, "mobilework-extensions-preview.js"));
      expect(readFileSync(pluginPath, "utf8")).toBe("preview\n");
    } finally {
      if (previousResourcesPath) process.resourcesPath = previousResourcesPath;
      else delete process.resourcesPath;
    }
  });

  test("stale Program Files builtin entries are not loaded beside the mirror", () => {
    const plugins = withManagedBuiltinPlugins([
      "C:\\Program Files\\MobileWork\\resources\\mobilecoder-plugins\\maf-shield.ts",
      "D:\\custom\\my-plugin.js",
    ]);
    expect(plugins.some((plugin) => /program files/i.test(plugin))).toBe(false);
    expect(plugins).toContain("D:\\custom\\my-plugin.js");
  });
});
