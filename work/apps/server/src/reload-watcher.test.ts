import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { NonSharedBuffer } from "node:buffer";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { mobileworkSkillsDir } from "@openwork/mobilework-paths";

import { ReloadEventStore } from "./events.js";
import { startReloadWatchers } from "./reload-watcher.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { ensureWorkspaceFiles } from "./workspace-init.js";

async function withWorkspace(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-reload-watcher-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const originalHome = process.env.HOME;
let tempHome: string;

// Linux + Bun < 1.3.14 的 fs.watch 对已替换目录返回死 watcher（仓库工具链底线
// Bun 1.3.14，见根 AGENTS.md「Toolchain」）；低于底线的环境跳过依赖目录替换/
// 中断重建 watcher 的用例，升级 Bun 后自动恢复执行（CI 为 ≥1.3.14，不受影响）。
const FS_WATCH_DEAD_ON_LINUX =
  process.platform === "linux" &&
  (() => {
    const [major = 0, minor = 0, patch = 0] = (process.versions.bun ?? "0.0.0").split(".").map(Number);
    return major < 1 || (major === 1 && (minor < 3 || (minor === 3 && patch < 14)));
  })();
const testWithLiveFsWatch = test.skipIf(FS_WATCH_DEAD_ON_LINUX);

beforeAll(async () => {
  tempHome = await mkdtemp(join(tmpdir(), "openwork-reload-watcher-home-"));
  process.env.HOME = tempHome;
});

afterAll(async () => {
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  await rm(tempHome, { recursive: true, force: true });
});

function buildConfig(root: string): { config: ServerConfig; workspace: WorkspaceInfo } {
  const workspace: WorkspaceInfo = {
    id: "ws_reload_test",
    name: "Reload Test",
    path: root,
    preset: "starter",
    workspaceType: "local",
  };
  return {
    workspace,
    config: {
      host: "127.0.0.1",
      port: 0,
      token: "token",
      hostToken: "host-token",
      corsOrigins: [],
      workspaces: [workspace],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "env",
      hostTokenSource: "env",
      logFormat: "pretty",
      logRequests: false,
    },
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForEvent(store: ReloadEventStore, workspaceId: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const items = store.list(workspaceId);
    if (items.length > 0) return items[0];
    await sleep(25);
  }
  return null;
}

function observeSharedSkills(config: ServerConfig, events: ReloadEventStore, debounceMs: number) {
  const changes: number[] = [];
  const watcher = startReloadWatchers({ config, reloadEvents: events, debounceMs, onSharedSkillsChanged: () => {
    changes.push(Date.now());
    for (const workspace of config.workspaces) expect(events.list(workspace.id)).toEqual([]);
  } });
  return { watcher, changes };
}

async function waitForChanges(changes: number[], count: number) {
  for (let attempt = 0; attempt < 40 && changes.length < count; attempt++) await sleep(25);
  expect(changes.length).toBeGreaterThanOrEqual(count);
}

describe("reload watcher fingerprints", () => {
  test("watches shared skill additions, resources, renames, edits, and deletions", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
      const events = new ReloadEventStore();
      const { watcher, changes } = observeSharedSkills(config, events, 30);
      const skillDir = join(sharedSkillsDir, "alpha");
      const skillPath = join(skillDir, "SKILL.md");

      try {
        await sleep(250);
        await watcher.refreshWorkspace(workspace.id, ["skills"]);
        await mkdir(skillDir, { recursive: true });
        await sleep(250);

        await writeFile(skillPath, "# Alpha\n", "utf8");
        await waitForChanges(changes, 1);

        await writeFile(join(skillDir, "reference.txt"), "one\n", "utf8");
        await waitForChanges(changes, 2);

        await rename(skillDir, join(sharedSkillsDir, "beta"));
        await waitForChanges(changes, 3);

        const renamedSkillPath = join(sharedSkillsDir, "beta", "SKILL.md");
        await sleep(250);
        await writeFile(renamedSkillPath, "# Beta\n", "utf8");
        await waitForChanges(changes, 4);

        await rm(join(sharedSkillsDir, "beta"), { recursive: true });
        await waitForChanges(changes, 5);
      } finally {
        watcher.close();
      }
    });
  });

  test("publishes one shared change once without requesting reload in any workspace", async () => {
    await withWorkspace(async (root) => {
      await withWorkspace(async (secondRoot) => {
          const { config, workspace } = buildConfig(root);
          const secondWorkspace: WorkspaceInfo = {
            ...workspace,
            id: "ws_reload_test_second",
            name: "Reload Test Second",
            path: secondRoot,
          };
          config.workspaces.push(secondWorkspace);
          config.authorizedRoots.push(secondRoot);

          const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
          const skillPath = join(sharedSkillsDir, "shared", "SKILL.md");
          await mkdir(join(sharedSkillsDir, "shared"), { recursive: true });
          await writeFile(skillPath, "# Shared\n", "utf8");

          const events = new ReloadEventStore();
          const { watcher, changes } = observeSharedSkills(config, events, 30);
          try {
            await sleep(250);
            await watcher.refreshWorkspace(workspace.id, ["skills"]);
            await watcher.refreshWorkspace(secondWorkspace.id, ["skills"]);
            await writeFile(skillPath, "# Updated shared\n", "utf8");

            await waitForChanges(changes, 1);
            expect(changes).toHaveLength(1);
            expect(events.list(workspace.id)).toEqual([]);
            expect(events.list(secondWorkspace.id)).toEqual([]);
          } finally {
            watcher.close();
          }
      });
    });
  });

  test("reconciles skill auth once for one shared fingerprint change", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
      const skillDir = join(sharedSkillsDir, "catalog-callback");
      const skillPath = join(skillDir, "SKILL.md");
      await mkdir(skillDir, { recursive: true });
      await writeFile(skillPath, "# Initial\n", "utf8");

      const events = new ReloadEventStore();
      let reconciles = 0;
      const watcher = startReloadWatchers({
        config,
        reloadEvents: events,
        debounceMs: 30,
        onSharedSkillsChanged: async () => {
          reconciles += 1;
        },
      });
      try {
        await sleep(250);
        await watcher.refreshWorkspace(workspace.id, ["skills"]);
        await writeFile(skillPath, "# Changed\n", "utf8");
        for (let attempt = 0; attempt < 40 && reconciles < 1; attempt += 1) {
          await sleep(25);
        }
        expect(reconciles).toBe(1);

        await writeFile(skillPath, "# Changed\n", "utf8");
        await sleep(150);
        expect(reconciles).toBe(1);
      } finally {
        watcher.close();
      }
    });
  });

  test("debounces shared skill events and stops them after close", async () => {
    await withWorkspace(async (root) => {
        const { config, workspace } = buildConfig(root);
        const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
        const skillPath = join(sharedSkillsDir, "shared", "SKILL.md");
        await mkdir(join(sharedSkillsDir, "shared"), { recursive: true });
        await writeFile(skillPath, "# Shared\n", "utf8");

        const events = new ReloadEventStore();
        const { watcher, changes } = observeSharedSkills(config, events, 50);
        try {
          await sleep(250);
          await watcher.refreshWorkspace(workspace.id, ["skills"]);
          await writeFile(skillPath, "# First\n", "utf8");
          await writeFile(skillPath, "# Second\n", "utf8");
          await waitForChanges(changes, 1);
          await sleep(150);
          expect(changes).toHaveLength(1);
          expect(events.list(workspace.id)).toEqual([]);

          watcher.close();
          await writeFile(skillPath, "# After close\n", "utf8");
          await sleep(150);
          expect(changes).toHaveLength(1);
          expect(events.list(workspace.id)).toEqual([]);
        } finally {
          watcher.close();
        }
    });
  });

  test("does not react to legacy workspace skill changes", async () => {
    await withWorkspace(async (root) => {
        const { config, workspace } = buildConfig(root);
        const legacySkillPath = join(root, ".mobile-coder", "skills", "legacy", "SKILL.md");
        await mkdir(join(root, ".mobile-coder", "skills", "legacy"), { recursive: true });
        await writeFile(legacySkillPath, "# Legacy\n", "utf8");

        const events = new ReloadEventStore();
        const { watcher, changes } = observeSharedSkills(config, events, 30);
        try {
          await sleep(250);
          await watcher.refreshWorkspace(workspace.id, ["skills"]);
          await writeFile(legacySkillPath, "# Changed legacy\n", "utf8");
          await sleep(200);

          expect(events.list(workspace.id)).toEqual([]);
          expect(changes).toHaveLength(0);
        } finally {
          watcher.close();
        }
    });
  });

  test("refreshes the shared skills baseline when all reload reasons are refreshed", async () => {
    await withWorkspace(async (root) => {
        const { config, workspace } = buildConfig(root);
        const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
        const skillPath = join(sharedSkillsDir, "shared", "SKILL.md");
        await mkdir(join(sharedSkillsDir, "shared"), { recursive: true });
        await writeFile(skillPath, "# Shared\n", "utf8");

        const events = new ReloadEventStore();
        const { watcher, changes } = observeSharedSkills(config, events, 50);
        try {
          await sleep(250);
          await writeFile(skillPath, "# Updated before baseline refresh\n", "utf8");
          await watcher.refreshWorkspace(workspace.id);
          await sleep(150);

          expect(events.list(workspace.id)).toEqual([]);
          expect(changes).toHaveLength(0);
        } finally {
          watcher.close();
        }
    });
  });

  testWithLiveFsWatch("rebuilds shared skill watchers after the skills root is replaced", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
      const replacementDir = join(dirname(sharedSkillsDir), "skills-replacement");
      const skillPath = join(sharedSkillsDir, "SKILL.md");
      await mkdir(sharedSkillsDir, { recursive: true });
      await writeFile(skillPath, "# Original\n", "utf8");

      const events = new ReloadEventStore();
      const { watcher, changes } = observeSharedSkills(config, events, 30);
      try {
        await sleep(250);
        await watcher.refreshWorkspace(workspace.id, ["skills"]);
        await mkdir(replacementDir, { recursive: true });
        await writeFile(join(replacementDir, "SKILL.md"), "# Replacement\n", "utf8");
        await rm(sharedSkillsDir, { recursive: true });
        await rename(replacementDir, sharedSkillsDir);
        await waitForChanges(changes, 1);
        await sleep(250);
        await watcher.refreshWorkspace(workspace.id, ["skills"]);
        const eventCountBeforeEdit = changes.length;

        await writeFile(skillPath, "# Updated replacement\n", "utf8");
        await waitForChanges(changes, eventCountBeforeEdit + 1);
      } finally {
        watcher.close();
      }
    });
  });

  testWithLiveFsWatch("does not create watchers or reload events after close interrupts scanning", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const sharedSkillsDir = mobileworkSkillsDir(process.env.HOME);
      const skillPath = join(sharedSkillsDir, "shared", "SKILL.md");
      await mkdir(join(sharedSkillsDir, "shared"), { recursive: true });
      await writeFile(skillPath, "# Shared\n", "utf8");

      const events = new ReloadEventStore();
      const { watcher, changes } = observeSharedSkills(config, events, 30);
      try {
        await sleep(250);
        await watcher.refreshWorkspace(workspace.id, ["skills"]);

        const originalReaddir = fsPromises.readdir;
        let releaseReaddir = () => {};
        const readdirGate = new Promise<void>((resolve) => {
          releaseReaddir = resolve;
        });
        let readdirCalls = 0;
        type StringReaddirOptions = (fs.ObjectEncodingOptions & {
          withFileTypes?: false | undefined;
          recursive?: boolean | undefined;
        }) | BufferEncoding | null;
        type BufferReaddirOptions = {
          encoding: "buffer";
          withFileTypes?: false | undefined;
          recursive?: boolean | undefined;
        } | "buffer";
        type DirentReaddirOptions = fs.ObjectEncodingOptions & {
          withFileTypes: true;
          recursive?: boolean | undefined;
        };
        type BufferDirentReaddirOptions = {
          encoding: "buffer";
          withFileTypes: true;
          recursive?: boolean | undefined;
        };
        function delayedReaddir(path: fs.PathLike, options?: StringReaddirOptions): Promise<string[]>;
        function delayedReaddir(path: fs.PathLike, options: BufferReaddirOptions): Promise<NonSharedBuffer[]>;
        function delayedReaddir(path: fs.PathLike, options?: StringReaddirOptions): Promise<string[] | NonSharedBuffer[]>;
        function delayedReaddir(path: fs.PathLike, options: DirentReaddirOptions): Promise<fs.Dirent[]>;
        function delayedReaddir(path: fs.PathLike, options: BufferDirentReaddirOptions): Promise<fs.Dirent<NonSharedBuffer>[]>;
        async function delayedReaddir(
          path: fs.PathLike,
          options?: StringReaddirOptions | BufferReaddirOptions | DirentReaddirOptions | BufferDirentReaddirOptions,
        ): Promise<string[] | NonSharedBuffer[] | fs.Dirent[] | fs.Dirent<NonSharedBuffer>[]> {
          void options;
          readdirCalls += 1;
          await readdirGate;
          return await originalReaddir(path, { withFileTypes: true });
        }
        const readdirSpy = spyOn(fsPromises, "readdir").mockImplementation(delayedReaddir);
        const watchSpy = spyOn(fs, "watch");

        try {
          await writeFile(skillPath, "# Changed\n", "utf8");
          await mkdir(join(sharedSkillsDir, "new-skill"));
          for (let attempt = 0; attempt < 40 && readdirCalls < 2; attempt += 1) {
            await sleep(25);
          }
          expect(readdirCalls).toBeGreaterThanOrEqual(2);

          watcher.close();
          const watcherCountAtClose = watchSpy.mock.calls.length;
          releaseReaddir();
          await sleep(150);

          expect(watchSpy.mock.calls).toHaveLength(watcherCountAtClose);
          expect(changes).toHaveLength(0);
          expect(events.list(workspace.id)).toEqual([]);
          expect(changes).toHaveLength(0);
        } finally {
          releaseReaddir();
          watchSpy.mockRestore();
          readdirSpy.mockRestore();
        }
      } finally {
        watcher.close();
      }
    });
  });

  test("does not emit when a watched file is rewritten with identical content", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const configPath = join(root, "mobile-coder.jsonc");
      const content = '{ "plugin": ["demo"] }\n';
      await writeFile(configPath, content, "utf8");

      const events = new ReloadEventStore();
      const watcher = startReloadWatchers({ config, reloadEvents: events, debounceMs: 30 });
      try {
        await watcher.refreshWorkspace(workspace.id);
        await writeFile(configPath, content, "utf8");
        await sleep(120);

        expect(events.list(workspace.id)).toEqual([]);
      } finally {
        watcher.close();
      }
    });
  });

  test("emits when project config content changes while running", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const configPath = join(root, "mobile-coder.jsonc");
      await writeFile(configPath, '{ "plugin": ["demo"] }\n', "utf8");

      const events = new ReloadEventStore();
      const watcher = startReloadWatchers({ config, reloadEvents: events, debounceMs: 30 });
      try {
        await watcher.refreshWorkspace(workspace.id);
        await writeFile(configPath, '{ "plugin": ["changed"] }\n', "utf8");

        const event = await waitForEvent(events, workspace.id);
        expect(event?.reason).toBe("config");
        expect(event?.trigger?.name).toBe("mobile-coder.jsonc");
      } finally {
        watcher.close();
      }
    });
  });

  test("suppresses internal workspace bootstrap writes after refreshing the baseline", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      const events = new ReloadEventStore();
      const watcher = startReloadWatchers({ config, reloadEvents: events, debounceMs: 100 });
      try {
        await watcher.refreshWorkspace(workspace.id);
        const ensured = await ensureWorkspaceFiles(root, "starter");
        await watcher.refreshWorkspace(workspace.id, ensured.reloadReasons);
        await sleep(250);

        expect(ensured.reloadReasons.sort()).toEqual([]);
        expect(events.list(workspace.id)).toEqual([]);
      } finally {
        watcher.close();
      }
    });
  });

  test("watches hidden project opencode config files", async () => {
    await withWorkspace(async (root) => {
      const { config, workspace } = buildConfig(root);
      await mkdir(join(root, ".mobile-coder"), { recursive: true });

      const events = new ReloadEventStore();
      const watcher = startReloadWatchers({ config, reloadEvents: events, debounceMs: 30 });
      try {
        await watcher.refreshWorkspace(workspace.id);
        await sleep(75);
        await writeFile(join(root, ".mobile-coder", "mobile-coder.jsonc"), '{ "mcp": {} }\n', "utf8");

        const event = await waitForEvent(events, workspace.id);
        expect(event?.reason).toBe("config");
        expect(event?.trigger?.name).toBe("mobile-coder.jsonc");
      } finally {
        watcher.close();
      }
    });
  });
});
