import { describe, expect, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureWorkspaceFiles, ensureWorkspaceFilesBestEffort } from "./workspace-init.js";
import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";
import {
  openworkExtensionsPreviewPluginPath,
  openworkMobileworkAuthPluginPath,
  openworkPluginPath,
} from "./openwork-extensions-plugin-path.js";

async function withWorkspace(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-workspace-init-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("ensureWorkspaceFilesBestEffort", () => {
  test("skips unreachable workspaces and still initializes the rest", async () => {
    await withWorkspace(async (root) => {
      // 构造必失败路径:中间某级是普通文件,ensureDir 必抛(等价于盘符不可达)。
      await mkdir(join(root, "blocked"), { recursive: true });
      await writeFile(join(root, "blocked", "file-as-dir"), "x");
      const bad = join(root, "blocked", "file-as-dir", "ws");
      const good = join(root, "good");

      await expect(
        ensureWorkspaceFilesBestEffort([
          { path: bad, preset: "starter" },
          { path: good, preset: "starter" },
        ]),
      ).resolves.toBeUndefined();

      const openwork = await readFile(join(good, ".mobilework", "workspace.json"), "utf8");
      expect(openwork).toContain('"authorizedRoots"');
    });
  });
});

describe("ensureWorkspaceFiles", () => {
  test("creates OpenWork workspace config without writing opencode config", async () => {
    await withWorkspace(async (root) => {
      const result = await ensureWorkspaceFiles(root, "starter");
      const openwork = await readFile(join(root, ".mobilework", "workspace.json"), "utf8");
      await expect(readFile(join(root, "mobilework.jsonc"), "utf8")).rejects.toThrow();
      expect(openwork).toContain('"authorizedRoots"');
      await expect(stat(join(root, ".opencode"))).rejects.toThrow();
      await expect(stat(join(root, ".mobile-coder"))).resolves.toBeDefined();
      await expect(stat(join(root, ".mobilework", "node_modules"))).rejects.toThrow();
      expect(result.reloadReasons).toEqual([]);

      const secondResult = await ensureWorkspaceFiles(root, "starter");
      expect(secondResult).toEqual({ changed: false, reloadReasons: [] });
    });
  });

  test("writes the workspace marker file (idempotent) — 孤儿判定/子目录扫描的唯一磁盘事实", async () => {
    await withWorkspace(async (root) => {
      await ensureWorkspaceFiles(root, "starter");
      const marker = mobileworkWorkspaceMarkerPath(root);
      const raw = await readFile(marker, "utf8");
      expect(JSON.parse(raw).version).toBe(1);

      // 幂等：再次 ensure 不重写（保留原 createdAt）。
      const before = await stat(marker);
      await ensureWorkspaceFiles(root, "starter");
      const after = await stat(marker);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    });
  });

  test("uses shipped extension preview plugin", async () => {
    const pluginPath = openworkExtensionsPreviewPluginPath();
    const plugin = await readFile(pluginPath, "utf8");
    expect(pluginPath).toContain(join("mobilecoder-plugins", "mobilework-extensions-preview.ts"));
    expect(plugin).toContain("automationTools");
    expect(plugin).not.toMatch(/openwork_extension_call|openwork_ui_|recording_/);
  });

  test("uses the shipped MobileWork auth plugin", async () => {
    const pluginPath = openworkMobileworkAuthPluginPath();
    const plugin = await readFile(pluginPath, "utf8");
    expect(pluginPath).toContain(join("mobilecoder-plugins", "mobilework-auth.ts"));
    expect(plugin).toContain("createMobileworkAuthPlugin");
  });

  test("uses external resources plugin path in packaged Electron", () => {
    const previousResourcesPath = process.resourcesPath;
    const resourcesPath = join("/Applications", "OpenWork.app", "Contents", "Resources");
    process.resourcesPath = resourcesPath;
    try {
      const pluginPath = openworkPluginPath(
        "mobilework-extensions-preview",
        join(resourcesPath, "app.asar", "server", "dist"),
      );

      expect(pluginPath).toBe(join(resourcesPath, "mobilecoder-plugins", "mobilework-extensions-preview.js"));
      expect(pluginPath).not.toContain("app.asar");
    } finally {
      if (previousResourcesPath) {
        process.resourcesPath = previousResourcesPath;
      } else {
        delete process.resourcesPath;
      }
    }
  });

  test("does not create workspace extension preview plugin", async () => {
    await withWorkspace(async (root) => {
      await ensureWorkspaceFiles(root, "starter");
      await expect(stat(join(root, ".mobile-coder", "plugins", "mobilework-extensions-preview.ts"))).rejects.toThrow();
    });
  });

  test("does not rewrite existing OpenWork agents", async () => {
    await withWorkspace(async (root) => {
      await mkdir(join(root, ".mobile-coder", "agents"), { recursive: true });
      await writeFile(join(root, ".mobile-coder", "agents", "openwork.md"), "---\ndescription: Old\n---\n\nOld instructions\n", "utf8");
      const result = await ensureWorkspaceFiles(root, "starter");
      const agent = await readFile(join(root, ".mobile-coder", "agents", "openwork.md"), "utf8");
      expect(agent).toContain("Old instructions");
      expect(agent).not.toContain("OpenWork Artifacts");
      expect(result.reloadReasons).toEqual([]);
    });
  });

  test("does not rewrite an existing valid opencode config", async () => {
    await withWorkspace(async (root) => {
      const configPath = join(root, "mobilework.jsonc");
      const config = `{
  // User formatting should survive routine workspace resolution.
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "custom"
}
`;
      await writeFile(configPath, config, "utf8");

      const result = await ensureWorkspaceFiles(root, "starter");

      expect(await readFile(configPath, "utf8")).toBe(config);
      expect(result.reloadReasons).not.toContain("config");
    });
  });

  test("does not add a default agent to an existing valid opencode config", async () => {
    await withWorkspace(async (root) => {
      const configPath = join(root, "mobilework.jsonc");
      const config = `{
  // Existing project configs must not trigger reload events on route reads.
  "$schema": "https://opencode.ai/config.json"
}
`;
      await writeFile(configPath, config, "utf8");

      const result = await ensureWorkspaceFiles(root, "starter");

      expect(await readFile(configPath, "utf8")).toBe(config);
      expect(result.reloadReasons).not.toContain("config");
    });
  });

  test("does not repair or inject into desktop-created schema-only opencode config", async () => {
    await withWorkspace(async (root) => {
      await mkdir(join(root, ".mobilework"), { recursive: true });
      await writeFile(join(root, ".mobilework", "workspace.json"), "{}\n", "utf8");
      const configPath = join(root, "mobilework.jsonc");
      await writeFile(configPath, `{
  "$schema": "https://opencode.ai/config.json"
}
`, "utf8");

      const result = await ensureWorkspaceFiles(root, "starter");
      const config = await readFile(configPath, "utf8");

      expect(config).toBe(`{
  "$schema": "https://opencode.ai/config.json"
}
`);
      expect(result.reloadReasons).not.toContain("config");
    });
  });

  // 回归:插件依赖预置以前在这里就地 `cp(..., { recursive: true })`,npm 生成的
  // `.bin/*` 相对符号链接会被 Node 解析成**绝对**路径写进工作区(指回 App 安装
  // 目录,App 一移动就悬空);FAT32/exFAT 上更是直接建不出链接、留下半个
  // node_modules 被复播种守卫永久跳过。现在统一委派给
  // @openwork/mobilework-paths/opencode-seed(dereference + tmp/rename)。
  test("seeds opencode plugin deps without leaving symlinks behind", async () => {
    await withWorkspace(async (root) => {
      const seedDir = join(root, "seed");
      const binDir = join(seedDir, "node_modules", ".bin");
      await mkdir(join(seedDir, "node_modules", "uuid", "bin"), { recursive: true });
      await mkdir(binDir, { recursive: true });
      await writeFile(join(seedDir, "node_modules", "uuid", "bin", "uuid"), "#!/usr/bin/env node\n", "utf8");
      await symlink(join("..", "uuid", "bin", "uuid"), join(binDir, "uuid"));
      await writeFile(join(seedDir, "package.json"), '{"name":"seed"}\n', "utf8");
      await writeFile(join(seedDir, "package-lock.json"), '{"lockfileVersion":3}\n', "utf8");

      const previousSeed = process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR;
      process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR = seedDir;
      try {
        const workspace = join(root, "ws");
        await ensureWorkspaceFiles(workspace, "starter");

        const seeded = join(workspace, ".mobile-coder", "node_modules", ".bin", "uuid");
        expect((await lstat(seeded)).isSymbolicLink()).toBe(false);
        expect(await readFile(seeded, "utf8")).toBe("#!/usr/bin/env node\n");
        // 原生引擎不消费旧 npm 锁文件，来源即使残留也不再复制。
        await expect(stat(join(workspace, ".mobile-coder", "package-lock.json"))).rejects.toThrow();
        expect(await readFile(join(workspace, ".mobile-coder", ".npmrc"), "utf8"))
          .toContain("registry=https://");
      } finally {
        if (previousSeed === undefined) delete process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR;
        else process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR = previousSeed;
      }
    });
  });

  test("writes the opencode registry mirror even without a seed dir", async () => {
    await withWorkspace(async (root) => {
      const previousSeed = process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR;
      delete process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR;
      try {
        const workspace = join(root, "ws");
        await ensureWorkspaceFiles(workspace, "starter");

        expect(await readFile(join(workspace, ".mobile-coder", ".npmrc"), "utf8"))
          .toContain("registry=https://");
        await expect(stat(join(workspace, ".mobile-coder", "node_modules"))).rejects.toThrow();
      } finally {
        if (previousSeed !== undefined) process.env.MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR = previousSeed;
      }
    });
  });
});
