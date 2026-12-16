import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";

import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir, homedir } from "node:os";

import {
  ensureMobileworkGlobalSkillsDiscovery,
  globalSkillsLinkType,
  globalSkillsPathIdentity,
  globalMobileworkConfigPath,
  isMobileworkConfigFileName,
  legacyMigrationMoves,
  MOBILEWORK_CONFIG_BASENAME,
  MOBILEWORK_MCP_IMPORT_PATH_PREFIX,
  mobileworkConfigDir,
  mobileworkConfigPath,
  mobileworkExpertCatalogPath,
  mobileworkExpertInstallMarkerPath,
  mobileworkExpertKindDir,
  mobileworkExpertMetaPath,
  mobileworkExpertPackageDir,
  mobileworkExpertsDir,
  mobileworkToolMetaPath,
  sanitizeEngineToolToken,
  workspaceSlug,
  pluginReportingRoot,
  resolveReportingIdentity,
  resolveReportAuthorization,
  mobileworkGlobalAgentPath,
  mobileworkGlobalAgentsDir,
  mobileworkRoot,
  mobileworkVenusguardDir,
  mobileworkSkillsDir,
  mobileworkSkillsEnabledDir,
  mobileworkSkillsStagingDir,
  prepareMobileworkEnabledSkillsDiscovery,
  listSkillPackages,
  syncMobileworkEnabledSkillsOverlay,
  mobileworkXdgPaths,
  isExpertPackageKind,
  EXPERT_PACKAGE_KINDS,
  resolveMobileworkDirName,
  mobileworkEngineHostRoot,
  resolveOpencodeConfigDir,
  migrateLegacyEngineConfigDir,
  resolveElectronUserDataDir,
  resolveEnvStorePath,
  resolveServerConfigPath,
} from "./index.mjs";
import {
  ensureMobileworkConfig,
  ensureMobileworkRuntimeConfig,
} from "./config.mjs";

const HOME = "/home/testuser";

describe("mobilework paths", () => {
  it("roots under ~/.mobilework on all platforms", () => {
    assert.equal(mobileworkRoot(HOME), path.join(HOME, ".mobilework"));
    assert.equal(mobileworkConfigDir(HOME), path.join(HOME, ".mobilework", "config"));
  });

  it("honors MOBILEWORK_DIR_NAME for the home data root without touching workspace inbox names", () => {
    const env = { MOBILEWORK_DIR_NAME: ".mobilework-uat", HOME };
    assert.equal(resolveMobileworkDirName(env), ".mobilework-uat");
    assert.equal(resolveMobileworkDirName({}), ".mobilework");
    assert.equal(resolveMobileworkDirName({ MOBILEWORK_DIR_NAME: "../escape" }), ".mobilework");
    assert.equal(resolveMobileworkDirName({ MOBILEWORK_DIR_NAME: "cmcc/.mobilework_uat" }), "cmcc/.mobilework_uat");
    assert.equal(mobileworkRoot(HOME, { MOBILEWORK_DIR_NAME: "cmcc/.mobilework" }), path.join(HOME, "cmcc", ".mobilework"));
    for (const invalid of ["/etc/passwd", "cmcc/../escape", "cmcc//x", "cmcc/", "cmcc\\x", "C:/x", "."]) {
      assert.equal(resolveMobileworkDirName({ MOBILEWORK_DIR_NAME: invalid }), ".mobilework", invalid);
    }
    assert.equal(resolveMobileworkDirName({ MOBILEWORK_DIR_NAME: "  " }), ".mobilework");
    assert.equal(mobileworkRoot(HOME, env), path.join(HOME, ".mobilework-uat"));
    assert.equal(
      mobileworkConfigDir(HOME, env),
      path.join(HOME, ".mobilework-uat", "config"),
    );
    assert.equal(
      resolveServerConfigPath(env),
      path.join(HOME, ".mobilework-uat", "config", "server.json"),
    );
    assert.equal(
      resolveEnvStorePath(env),
      path.join(HOME, ".mobilework-uat", "config", "env.json"),
    );
    assert.equal(
      mobileworkExpertsDir(HOME, env),
      path.join(HOME, ".mobilework-uat", "experts"),
    );
    assert.equal(
      mobileworkSkillsDir(HOME, env),
      path.join(HOME, ".mobilework-uat", "skills"),
    );
    assert.equal(
      mobileworkXdgPaths(HOME, env).opencodeConfigDir,
      path.join(HOME, ".mobilework-uat", "skills-activated"),
    );
    assert.equal(
      resolveElectronUserDataDir(env),
      path.join(HOME, ".mobilework-uat", "electron"),
    );
    assert.equal(
      resolveServerConfigPath({ HOME }),
      path.join(HOME, ".mobilework", "config", "server.json"),
    );
  });

  it("resolves user skills under .mobilework on macOS and Windows homes", () => {
    assert.equal(
      mobileworkSkillsDir("/Users/testuser"),
      path.join("/Users/testuser", ".mobilework", "skills"),
    );
    assert.equal(
      mobileworkSkillsDir("C:\\Users\\testuser"),
      path.join("C:\\Users\\testuser", ".mobilework", "skills"),
    );
    assert.equal(
      mobileworkSkillsDir(undefined, {
        MOBILEWORK_SKILLS_DIR: "/Users/xiaodong/.mobilework/skills",
      }),
      path.resolve("/Users/xiaodong/.mobilework/skills"),
    );
    assert.equal(
      mobileworkSkillsDir(undefined, { HOME: "/Users/runtime-home" }),
      path.join("/Users/runtime-home", ".mobilework", "skills"),
    );
    assert.equal(
      mobileworkSkillsDir(undefined, { USERPROFILE: "C:\\Users\\runtime-home" }),
      path.join("C:\\Users\\runtime-home", ".mobilework", "skills"),
    );
    assert.equal(
      mobileworkSkillsEnabledDir("/Users/testuser"),
      path.join("/Users/testuser", ".mobilework", "skills-enabled"),
    );
    assert.equal(
      mobileworkSkillsStagingDir("/Users/testuser"),
      path.join("/Users/testuser", ".mobilework", "skill-staging"),
    );
    assert.equal(
      mobileworkSkillsStagingDir(undefined, {
        MOBILEWORK_SKILLS_DIR: "/Users/xiaodong/.mobilework/skills",
      }),
      path.resolve("/Users/xiaodong/.mobilework/skill-staging"),
    );
    assert.equal(
      mobileworkSkillsEnabledDir(undefined, {
        MOBILEWORK_SKILLS_DIR: "/Users/xiaodong/.mobilework/skills",
      }),
      path.resolve("/Users/xiaodong/.mobilework/skills-enabled"),
    );
    assert.equal(
      mobileworkSkillsEnabledDir(undefined, {
        MOBILEWORK_SKILLS_ENABLED_DIR: "/tmp/overlay-skills",
      }),
      path.resolve("/tmp/overlay-skills"),
    );
  });

  it("honors the desktop VenusGuard absolute-path contract when homeDir is omitted", () => {
    const override = path.join(HOME, "runtime", "venusguard");
    assert.equal(
      mobileworkVenusguardDir(undefined, { MOBILEWORK_VENUSGUARD_DIR: override }),
      path.resolve(override),
    );
    assert.equal(
      mobileworkVenusguardDir(HOME, { MOBILEWORK_VENUSGUARD_DIR: override }),
      path.join(HOME, ".mobilework", "venusguard"),
    );
  });

  it("resolves server and env stores under config/", () => {
    assert.equal(
      resolveServerConfigPath({ HOME, MOBILEWORK_SERVER_CONFIG: "" }),
      path.join(HOME, ".mobilework", "config", "server.json"),
    );
    assert.equal(
      resolveEnvStorePath({ HOME, MOBILEWORK_ENV_STORE: "" }),
      path.join(HOME, ".mobilework", "config", "env.json"),
    );
    assert.equal(
      resolveServerConfigPath({ MOBILEWORK_SERVER_CONFIG: "/tmp/custom/server.json" }),
      path.resolve("/tmp/custom/server.json"),
    );
  });

  it("resolves electron userData under .mobilework/electron", () => {
    assert.equal(
      resolveElectronUserDataDir({ HOME }),
      path.join(HOME, ".mobilework", "electron"),
    );
    assert.equal(
      resolveElectronUserDataDir({ HOME }, { dev: true }),
      path.join(HOME, ".mobilework", "electron-dev"),
    );
    assert.equal(
      resolveElectronUserDataDir({ HOME }, { dirName: ".mobilework-uat" }),
      path.join(HOME, ".mobilework-uat", "electron"),
    );
  });

  it("electron userData: explicit homeDir beats env.HOME (main-process anchoring)", () => {
    // 主进程传 app.getPath("home") 时，机器上残留的 HOME 不得把 userData 劈走；
    // 显式 MOBILEWORK_ELECTRON_USERDATA 覆盖仍然最高优先。
    assert.equal(
      resolveElectronUserDataDir({ HOME }, { homeDir: "C:\\Users\\system-home" }),
      path.join("C:\\Users\\system-home", ".mobilework", "electron"),
    );
    assert.equal(
      resolveElectronUserDataDir(
        { HOME, MOBILEWORK_ELECTRON_USERDATA: "/tmp/dogfood-userdata" },
        { homeDir: "C:\\Users\\system-home" },
      ),
      path.resolve("/tmp/dogfood-userdata"),
    );
  });


  it("places opencode xdg trees under .mobilework/xdg", () => {
    const xdg = mobileworkXdgPaths(HOME);
    assert.equal(xdg.opencodeConfigDir, path.join(HOME, ".mobilework", "skills-activated"));
    assert.equal(xdg.xdgDataHome, path.join(HOME, ".mobilework", "xdg", "data"));
  });

  it("migrates the legacy xdg/config/opencode dir to skills-activated", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-engine-config-migrate-"));
    try {
      const oldDir = path.join(root, "xdg", "config", "opencode");
      mkdirSync(path.join(oldDir, "agents"), { recursive: true });
      writeFileSync(path.join(oldDir, "agents", "reviewer.md"), "x");
      const moved = await migrateLegacyEngineConfigDir(root);
      assert.equal(moved.status, "moved");
      assert.equal(existsSync(path.join(root, "skills-activated", "agents", "reviewer.md")), true);
      assert.equal(existsSync(oldDir), false);
      // 二次执行 noop；目标已存在时保留两边不覆盖
      assert.equal((await migrateLegacyEngineConfigDir(root)).status, "noop");
      mkdirSync(oldDir, { recursive: true });
      assert.equal((await migrateLegacyEngineConfigDir(root)).status, "exists");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves engine config dir from explicit env or the MobileWork data root only", () => {
    assert.equal(
      resolveOpencodeConfigDir({
        HOME: "/ignored",
        XDG_CONFIG_HOME: "/xdg",
        MOBILE_CODER_CONFIG_DIR: "/explicit/opencode",
      }),
      path.resolve("/explicit/opencode"),
    );
    // XDG_CONFIG_HOME / HOME 下的 ~/.config/opencode 是其它 opencode 安装的目录，
    // MobileWork 不再回落到那里。
    assert.equal(
      resolveOpencodeConfigDir({ HOME, XDG_CONFIG_HOME: "/xdg" }),
      path.join(HOME, ".mobilework", "skills-activated"),
    );
    assert.equal(
      resolveOpencodeConfigDir({ HOME }),
      path.join(HOME, ".mobilework", "skills-activated"),
    );
    assert.equal(
      resolveOpencodeConfigDir({ HOME, MOBILEWORK_DIR_NAME: "cmcc/.mobilework" }),
      path.join(HOME, "cmcc/.mobilework", "skills-activated"),
    );
  });

  it("lists legacy migration sources on linux", () => {
    const moves = legacyMigrationMoves(HOME, "linux", {});
    assert.ok(moves.some((move) => move.from.endsWith(path.join(".config", "mobilework", "env.json"))));
    assert.ok(moves.some((move) => move.to === path.join(HOME, ".mobilework", "electron")));
  });

  it("lists legacy migration sources on win32", () => {
    const home = "C:\\Users\\test";
    const appData = "C:\\Users\\test\\AppData\\Roaming";
    const moves = legacyMigrationMoves(home, "win32", { APPDATA: appData });
    assert.ok(
      moves.some(
        (move) =>
          move.from === path.join(appData, "mobilework", "env.json") &&
          move.to === path.join(home, ".mobilework", "config", "env.json"),
      ),
    );
    assert.ok(
      moves.some(
        (move) =>
          move.label === "OpenCode data" &&
          move.from === path.join(home, ".local", "share", "opencode"),
      ),
    );
  });

  it("lists legacy migration sources on darwin", () => {
    const moves = legacyMigrationMoves("/Users/test", "darwin", {});
    assert.ok(
      moves.some((move) =>
        move.from.endsWith(path.join("Library", "Application Support", "com.mobilework.app")),
      ),
    );
  });
});

describe("expert package store paths", () => {
  const EXPERTS = path.join(HOME, ".mobilework", "experts");

  it("roots the package store under ~/.mobilework/experts", () => {
    assert.equal(mobileworkExpertsDir(HOME), EXPERTS);
    assert.equal(mobileworkExpertCatalogPath(HOME), path.join(EXPERTS, ".catalog-cache.json"));
  });

  // Reporting's agentId → assetId map is install-global (the agents pool is one
  // flat namespace), so it lives beside the store — not once per workspace.
  it("puts the reporting expert-meta map beside the store, not per workspace", () => {
    assert.equal(mobileworkExpertMetaPath(HOME), path.join(EXPERTS, "expert-meta.json"));
  });

  // Reporting's mcpServerName → asset map is install-global for the same reason.
  it("puts the reporting tool-meta map beside the store, not per workspace", () => {
    assert.equal(mobileworkToolMetaPath(HOME), path.join(EXPERTS, "tool-meta.json"));
  });

  // Single shared engine tool-id sanitize (renderer denylist + server mapper).
  it("sanitizes MCP name segments exactly like the engine (McpCatalog.toolName)", () => {
    assert.equal(sanitizeEngineToolToken("afterSale-1"), "afterSale-1");
    assert.equal(sanitizeEngineToolToken("market.a b"), "market_a_b");
    assert.equal(sanitizeEngineToolToken("market.a "), "market_a_");
    assert.equal(sanitizeEngineToolToken("售後/查询"), "_____");
  });

  // MOBILEWORK_EXPERTS_DIR override (same pattern as mobileworkSkillsDir's
  // MOBILEWORK_SKILLS_DIR): honored only when homeDir is omitted, so an explicit
  // home always wins. Home itself resolves from env before os.homedir(), because
  // the server reads this store from a child process with a redirected HOME.
  it("honors MOBILEWORK_EXPERTS_DIR only when homeDir is omitted", () => {
    const override = path.join(HOME, "elsewhere", "experts");
    const env = { MOBILEWORK_EXPERTS_DIR: override };
    assert.equal(mobileworkExpertsDir(undefined, env), override);
    assert.equal(mobileworkExpertMetaPath(undefined, env), path.join(override, "expert-meta.json"));
    assert.equal(mobileworkExpertKindDir("installed", undefined, env), path.join(override, "installed"));
    assert.equal(mobileworkExpertsDir(HOME, env), EXPERTS);
    assert.equal(mobileworkExpertsDir(undefined, { HOME }), EXPERTS);
  });

  it("gives each source its own subdir and each package its own dir", () => {
    assert.deepEqual([...EXPERT_PACKAGE_KINDS], ["installed", "personal", "preset"]);
    for (const kind of EXPERT_PACKAGE_KINDS) {
      assert.equal(mobileworkExpertKindDir(kind, HOME), path.join(EXPERTS, kind));
      assert.equal(
        mobileworkExpertPackageDir(kind, "bid-expert-team", HOME),
        path.join(EXPERTS, kind, "bid-expert-team"),
      );
    }
    assert.equal(
      mobileworkExpertInstallMarkerPath("installed", "bid-expert-team", HOME),
      path.join(EXPERTS, "installed", "bid-expert-team", ".installing"),
    );
  });

  it("rejects unknown package kinds", () => {
    assert.equal(isExpertPackageKind("installed"), true);
    assert.equal(isExpertPackageKind("Installed"), false);
    assert.equal(isExpertPackageKind(undefined), false);
    assert.throws(() => mobileworkExpertKindDir("bundled", HOME), /Unknown expert package kind/);
  });

  // Slugs and agent ids come from expert.json inside downloaded zips; an unchecked
  // separator or ".." would let a package write outside experts/ or the agents pool.
  it("rejects slugs and agent ids that could escape their directory", () => {
    for (const bad of ["..", ".", "", "  ", "a/b", "a\\b", "../../etc/passwd"]) {
      assert.throws(
        () => mobileworkExpertPackageDir("installed", bad, HOME),
        /expert slug/,
        `slug ${JSON.stringify(bad)} should be rejected`,
      );
      assert.throws(
        () => mobileworkGlobalAgentPath(bad, HOME),
        /agent id/,
        `agent id ${JSON.stringify(bad)} should be rejected`,
      );
    }
  });

  // PRD §5.5: the pool lives under the EXISTING opencodeConfigDir on purpose —
  // moving MOBILE_CODER_CONFIG_DIR would relocate the plugin dependency seed.
  it("puts the global agents pool inside the unchanged opencode config dir", () => {
    const xdg = mobileworkXdgPaths(HOME);
    assert.equal(xdg.opencodeConfigDir, path.join(HOME, ".mobilework", "skills-activated"));
    assert.equal(mobileworkGlobalAgentsDir(HOME), path.join(xdg.opencodeConfigDir, "agents"));
    assert.equal(
      mobileworkGlobalAgentPath("contract-reviewer", HOME),
      path.join(xdg.opencodeConfigDir, "agents", "contract-reviewer.md"),
    );
  });

  // MOBILE_CODER_CONFIG_DIR override (same pattern as mobileworkSkillsDir's
  // MOBILEWORK_SKILLS_DIR): honored only when homeDir is omitted, so the
  // desktop dev mode — where the engine config dir lives OUTSIDE the
  // redirected virtual HOME — resolves the pool where the engine scans it.
  it("honors MOBILE_CODER_CONFIG_DIR only when homeDir is omitted", () => {
    const engineConfigDir = path.join(HOME, "user-data", "mobilework-dev-data", "skills-activated");
    const env = { MOBILE_CODER_CONFIG_DIR: engineConfigDir };

    // env set + homeDir omitted → engine config dir wins.
    assert.equal(
      mobileworkGlobalAgentsDir(undefined, env),
      path.join(engineConfigDir, "agents"),
    );
    assert.equal(
      mobileworkGlobalAgentPath("contract-reviewer", undefined, env),
      path.join(engineConfigDir, "agents", "contract-reviewer.md"),
    );

    // env unset + homeDir omitted → home-derived xdg path.
    const xdg = mobileworkXdgPaths(homedir());
    assert.equal(mobileworkGlobalAgentsDir(undefined, {}), path.join(xdg.opencodeConfigDir, "agents"));

    // explicit homeDir beats the env override.
    const homeXdg = mobileworkXdgPaths(HOME);
    assert.equal(mobileworkGlobalAgentsDir(HOME, env), path.join(homeXdg.opencodeConfigDir, "agents"));
    assert.equal(
      mobileworkGlobalAgentPath("contract-reviewer", HOME, env),
      path.join(homeXdg.opencodeConfigDir, "agents", "contract-reviewer.md"),
    );
  });
});

describe("MobileWork global skill discovery", () => {
  it("uses the other canonical root, preserves native skills, and exposes later files", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-skills-"));
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "system-home", ".mobilework", "skills");
    const nativeSkill = path.join(configDir, "skills", "native-skill", "SKILL.md");
    try {
      await mkdir(path.dirname(nativeSkill), { recursive: true });
      await writeFile(nativeSkill, "# native\n", "utf8");

      const first = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(first.created, true);
      assert.equal(first.target, path.join(configDir, "skill"));
      assert.equal(await realpath(first.target), await realpath(skillsDir));
      assert.equal(await readFile(nativeSkill, "utf8"), "# native\n");

      const installed = path.join(skillsDir, "content-creator-cn", "SKILL.md");
      await mkdir(path.dirname(installed), { recursive: true });
      await writeFile(installed, "# 中文内容创作者\n", "utf8");
      assert.equal(
        await readFile(path.join(first.target, "content-creator-cn", "SKILL.md"), "utf8"),
        "# 中文内容创作者\n",
      );

      const second = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(second.created, false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves occupied slots and chooses a deterministic alternate", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-slot-dir-"));
    const configDir = path.join(root, "opencode-config");
    const slotFile = path.join(configDir, "skills", "mobilework", "SKILL.md");
    try {
      await mkdir(path.dirname(slotFile), { recursive: true });
      await writeFile(slotFile, "# user-owned\n", "utf8");
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir: path.join(root, "managed-skills"),
      });
      assert.equal(result.ok, true);
      assert.equal(result.target, path.join(configDir, "skill"));
      assert.equal(await readFile(slotFile, "utf8"), "# user-owned\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves broken and wrong-target links and falls through to safe slots", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-slot-link-"));
    const configDir = path.join(root, "opencode-config");
    const slot = path.join(configDir, "skills", "mobilework");
    const skillsDir = path.join(root, "managed-skills");
    const missing = path.join(root, "missing-user-target");
    try {
      await mkdir(path.dirname(slot), { recursive: true });
      await symlink(missing, slot, "dir");
      const brokenResult = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(brokenResult.ok, true);
      assert.equal(brokenResult.target, path.join(configDir, "skill"));
      assert.equal(await readlink(slot), missing);

      const other = path.join(root, "other-user-target");
      await mkdir(other, { recursive: true });
      await rm(brokenResult.target);
      await symlink(other, brokenResult.target, "dir");
      const fallback = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(fallback.ok, false);
      assert.equal(await readlink(brokenResult.target), other);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("selects Windows junctions only when both source and link parent are local", () => {
    assert.equal(
      globalSkillsLinkType(
        "win32",
        "C:\\Users\\test\\.mobilework\\skills",
        "C:\\Users\\test\\opencode-config",
      ),
      "junction",
    );
    assert.equal(globalSkillsLinkType("win32", "\\\\server\\share\\skills", "C:\\config"), "dir");
    assert.equal(globalSkillsLinkType("win32", "\\\\?\\UNC\\server\\share\\skills", "C:\\config"), "dir");
    assert.equal(
      globalSkillsLinkType(
        "win32",
        "C:\\Users\\test\\.mobilework\\skills",
        "\\\\server\\share\\opencode-config",
      ),
      "dir",
    );
    assert.equal(globalSkillsLinkType("darwin", "/Users/test/.mobilework/skills"), "dir");
    assert.equal(globalSkillsLinkType("linux", "/home/test/.mobilework/skills"), "dir");
  });

  it("uses explicit Windows path identity for drive case and namespace variants", () => {
    assert.equal(
      globalSkillsPathIdentity("C:\\Users\\Test\\.mobilework\\skills", "win32"),
      globalSkillsPathIdentity("c:\\users\\test\\.mobilework\\skills", "win32"),
    );
    assert.equal(
      globalSkillsPathIdentity("\\\\?\\UNC\\Server\\Share\\Skills", "win32"),
      globalSkillsPathIdentity("\\\\server\\share\\skills", "win32"),
    );
    assert.notEqual(
      globalSkillsPathIdentity("C:\\Skills", "win32"),
      globalSkillsPathIdentity("D:\\Skills", "win32"),
    );
  });

  it("skips a symlinked plural root and uses the native singular root", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-root-link-"));
    const configDir = path.join(root, "opencode-config");
    const userRoot = path.join(root, "user-skills-root");
    const pluralRoot = path.join(configDir, "skills");
    try {
      await mkdir(configDir, { recursive: true });
      await mkdir(userRoot, { recursive: true });
      await symlink(userRoot, pluralRoot, "dir");
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir: path.join(root, "managed-skills"),
      });
      assert.equal(result.ok, true);
      assert.equal(result.target, path.join(configDir, "skill"));
      assert.equal(await realpath(pluralRoot), await realpath(userRoot));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reuses a canonical root symlink that directly resolves to the stable pool", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-root-ready-"));
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "managed-skills");
    const pluralRoot = path.join(configDir, "skills");
    try {
      await mkdir(configDir, { recursive: true });
      await mkdir(skillsDir, { recursive: true });
      await symlink(skillsDir, pluralRoot, "dir");
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(result.ok, true);
      assert.equal(result.created, false);
      assert.equal(result.target, pluralRoot);
      assert.equal(await realpath(pluralRoot), await realpath(skillsDir));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("treats a native canonical root that is the source itself as ready", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-self-source-"));
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(configDir, "skills");
    try {
      await mkdir(skillsDir, { recursive: true });
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });
      assert.equal(result.ok, true);
      assert.equal(result.created, false);
      assert.equal(result.target, skillsDir);
      assert.equal(existsSync(path.join(skillsDir, "mobilework")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never removes a user replacement that wins the post-create race", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-link-race-"));
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "managed-skills");
    const legacyConfig = path.join(root, "workspace", ".opencode", "opencode.jsonc");
    const legacyOriginal =
      `{\n  "skills": { "paths": [${JSON.stringify(skillsDir)}] }\n}\n`;
    const marker = "user replacement\n";
    const originalSymlink = fs.promises.symlink;
    const replacedTargets = [];
    try {
      await mkdir(path.dirname(legacyConfig), { recursive: true });
      await writeFile(legacyConfig, legacyOriginal, "utf8");
      fs.promises.symlink = async (target, linkPath, type) => {
        await originalSymlink(target, linkPath, type);
        replacedTargets.push(String(linkPath));
        await fs.promises.rm(linkPath, { force: true });
        await fs.promises.writeFile(linkPath, marker, "utf8");
      };
      syncBuiltinESMExports();

      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });

      assert.equal(result.ok, false);
      assert.deepEqual(
        replacedTargets.sort(),
        [path.join(configDir, "skill"), path.join(configDir, "skills")].sort(),
      );
      for (const target of replacedTargets) {
        assert.equal(await readFile(target, "utf8"), marker);
      }
      assert.equal(
        existsSync(
          path.join(
            configDir,
            "plugins",
            "mobilework-legacy-skill-paths-v2.js",
          ),
        ),
        false,
      );
      assert.equal(await readFile(legacyConfig, "utf8"), legacyOriginal);
    } finally {
      fs.promises.symlink = originalSymlink;
      syncBuiltinESMExports();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rechecks a newly-created root before writing through it", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-root-race-"));
    const configDir = path.join(root, "opencode-config");
    const skillsDir = path.join(root, "managed-skills");
    const pluralRoot = path.join(configDir, "skills");
    const userRoot = path.join(root, "user-root");
    const originalSymlink = fs.promises.symlink;
    try {
      await mkdir(userRoot, { recursive: true });
      fs.promises.symlink = async (target, linkPath, type) => {
        if (path.resolve(String(linkPath)) === path.resolve(pluralRoot)) {
          await originalSymlink(userRoot, pluralRoot, "dir");
          const error = new Error("root occupied");
          error.code = "EEXIST";
          throw error;
        }
        return originalSymlink(target, linkPath, type);
      };
      syncBuiltinESMExports();

      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir,
      });

      assert.equal(result.ok, true);
      assert.equal(result.target, path.join(configDir, "skill"));
      assert.equal(existsSync(path.join(userRoot, "mobilework")), false);
    } finally {
      fs.promises.symlink = originalSymlink;
      syncBuiltinESMExports();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("is concurrent and creates exactly one reusable link", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-concurrent-"));
    const options = {
      opencodeConfigDir: path.join(root, "opencode-config"),
      skillsDir: path.join(root, "managed-skills"),
    };
    try {
      const results = await Promise.all(
        Array.from({ length: 40 }, () => ensureMobileworkGlobalSkillsDiscovery(options)),
      );
      assert.ok(results.every((result) => result.ok));
      assert.equal(new Set(results.map((result) => result.target)).size, 1);
      assert.equal(results.filter((result) => result.created).length, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns a non-destructive diagnostic when every canonical root is unavailable", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-unavailable-"));
    const configDir = path.join(root, "opencode-config");
    const plural = path.join(configDir, "skills");
    const singular = path.join(configDir, "skill");
    try {
      await mkdir(configDir, { recursive: true });
      await writeFile(plural, "user file\n", "utf8");
      await writeFile(singular, "user file\n", "utf8");
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir: path.join(root, "managed-skills"),
      });
      assert.equal(result.ok, false);
      assert.match(result.diagnostic, /No safe OpenCode global skills slot/);
      assert.equal(await readFile(plural, "utf8"), "user file\n");
      assert.equal(await readFile(singular, "utf8"), "user file\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns degraded instead of throwing when the source cannot be prepared", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-source-failure-"));
    const source = path.join(root, "blocked-source");
    try {
      await writeFile(source, "not a directory\n", "utf8");
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: path.join(root, "opencode-config"),
        skillsDir: source,
      });
      assert.equal(result.ok, false);
      assert.match(result.diagnostic, /Unable to prepare MobileWork global skills discovery/);
      assert.equal(await readFile(source, "utf8"), "not a directory\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("falls back from an unwritable canonical root without changing it", {
    skip: process.platform === "win32",
  }, async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-global-readonly-"));
    const configDir = path.join(root, "opencode-config");
    const plural = path.join(configDir, "skills");
    try {
      await mkdir(plural, { recursive: true });
      await chmod(plural, 0o555);
      const result = await ensureMobileworkGlobalSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir: path.join(root, "managed-skills"),
      });
      assert.equal(result.ok, true);
      assert.equal(result.target, path.join(configDir, "skill"));
    } finally {
      await chmod(plural, 0o755).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  it(
    "creates an idempotent Windows junction with matching real paths",
    { skip: process.platform !== "win32" },
    async () => {
      const root = mkdtempSync(path.join(tmpdir(), "mw-global-junction-"));
      try {
        const first = await ensureMobileworkGlobalSkillsDiscovery({
          opencodeConfigDir: path.join(root, "opencode-config"),
          skillsDir: path.join(root, "managed-skills"),
        });
        assert.equal(first.linkType, "junction");
        assert.equal(await realpath(first.target), await realpath(first.source));
        const second = await ensureMobileworkGlobalSkillsDiscovery({
          opencodeConfigDir: path.join(root, "opencode-config"),
          skillsDir: path.join(root, "managed-skills"),
        });
        assert.equal(second.created, false);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe("MobileWork enabled-skills overlay", () => {
  async function writeSkill(pool, id) {
    const dir = path.join(pool, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "SKILL.md"),
      `---\nname: ${id}\ndescription: ${id} skill\n---\n`,
      "utf8",
    );
  }

  it("hides disabled packages from the overlay without deleting the install pool", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "meeting-and-brief");
      await writeSkill(pool, "workday-calendar");
      const seeded = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.equal(seeded.ok, true);
      assert.equal(
        await realpath(path.join(overlay, "meeting-and-brief")),
        await realpath(path.join(pool, "meeting-and-brief")),
      );
      assert.equal(
        await realpath(path.join(overlay, "workday-calendar")),
        await realpath(path.join(pool, "workday-calendar")),
      );

      const disabled = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["workday-calendar"],
      });
      assert.equal(disabled.ok, true);
      assert.equal(existsSync(path.join(overlay, "meeting-and-brief")), false);
      assert.equal(existsSync(path.join(pool, "meeting-and-brief", "SKILL.md")), true);
      assert.equal(
        await realpath(path.join(overlay, "workday-calendar")),
        await realpath(path.join(pool, "workday-calendar")),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports newly created and replaced junctions as added", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-added-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "meeting-and-brief");
      await writeSkill(pool, "workday-calendar");

      const seeded = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.deepEqual([...seeded.added].sort(), ["meeting-and-brief", "workday-calendar"]);

      // 相同启用集重复同步：junction 已存在且指向一致，不产生新增。
      const idempotent = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.deepEqual(idempotent.added, []);

      // 禁用方向只移除，不算新增。
      const disabled = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["workday-calendar"],
      });
      assert.deepEqual(disabled.added, []);
      assert.deepEqual(disabled.removed, ["meeting-and-brief"]);

      // 重新启用：junction 重建，进入 added（引擎提示词需要进程重启才会刷新）。
      const reEnabled = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["meeting-and-brief", "workday-calendar"],
      });
      assert.deepEqual(reEnabled.added, ["meeting-and-brief"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps a persisted overlay across seed-if-empty boots", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-keep-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "meeting-and-brief");
      await writeSkill(pool, "workday-calendar");
      await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["workday-calendar"],
      });
      const restarted = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.equal(restarted.ok, true);
      assert.equal(existsSync(path.join(overlay, "meeting-and-brief")), false);
      assert.equal(existsSync(path.join(overlay, "workday-calendar")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("permanently excludes retired managed skills from the overlay", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-retired-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "widget");
      await writeSkill(pool, "workday-calendar");

      const first = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.equal(first.ok, true);
      assert.equal(existsSync(path.join(overlay, "widget")), false);
      assert.equal(
        await realpath(path.join(overlay, "workday-calendar")),
        await realpath(path.join(pool, "workday-calendar")),
      );

      const second = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
      });
      assert.equal(second.ok, true);
      assert.equal(existsSync(path.join(overlay, "widget")), false);
      assert.equal(existsSync(path.join(overlay, "workday-calendar")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("quarantines occupied slots in the delete traversal and converges idempotently", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-quarantine-del-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    const quarantine = path.join(root, "skills-quarantine");
    try {
      await writeSkill(pool, "meeting-and-brief");
      // 模拟智能体在符号链接路径下 mkdir 穿透落成的真实目录。
      const occupied = path.join(overlay, "renamed-by-agent");
      await mkdir(occupied, { recursive: true });
      await writeFile(path.join(occupied, "SKILL.md"), "leftover skill body\n", "utf8");

      const synced = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: [],
      });
      assert.equal(synced.ok, true);
      assert.deepEqual(synced.diagnostics, []);
      assert.deepEqual(synced.quarantined, [occupied]);
      assert.equal(existsSync(occupied), false);
      const stamps = fs.readdirSync(quarantine);
      assert.equal(stamps.length, 1);
      assert.match(stamps[0], /^\d+$/);
      assert.equal(
        await readFile(path.join(quarantine, stamps[0], "renamed-by-agent", "SKILL.md"), "utf8"),
        "leftover skill body\n",
      );

      // 收敛幂等：隔离后再 sync 无 diagnostics、ok:true，不再产生新隔离。
      const again = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: [],
      });
      assert.equal(again.ok, true);
      assert.deepEqual(again.diagnostics, []);
      assert.deepEqual(again.quarantined, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("quarantines an occupied slot in the enable traversal and re-links the skill", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-quarantine-add-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "meeting-and-brief");
      const occupied = path.join(overlay, "meeting-and-brief");
      await mkdir(occupied, { recursive: true });
      await writeFile(path.join(occupied, "SKILL.md"), "occupied slot body\n", "utf8");

      const synced = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["meeting-and-brief"],
      });
      assert.equal(synced.ok, true);
      assert.deepEqual(synced.diagnostics, []);
      assert.deepEqual(synced.quarantined, [occupied]);
      assert.deepEqual(synced.added, ["meeting-and-brief"]);
      assert.equal(
        await realpath(path.join(overlay, "meeting-and-brief")),
        await realpath(path.join(pool, "meeting-and-brief")),
      );
      const stamps = fs.readdirSync(path.join(root, "skills-quarantine"));
      assert.equal(stamps.length, 1);
      assert.equal(
        await readFile(
          path.join(root, "skills-quarantine", stamps[0], "meeting-and-brief", "SKILL.md"),
          "utf8",
        ),
        "occupied slot body\n",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the quarantine directory outside the overlay listing", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-quarantine-outside-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkill(pool, "meeting-and-brief");
      const occupied = path.join(overlay, "renamed-by-agent");
      await mkdir(occupied, { recursive: true });
      const synced = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: [],
      });
      assert.equal(synced.ok, true);
      // 覆盖层占用与可用事实共同决定待生效项：
      // 隔离区必须落在 overlay 之外，否则条目会永久 pending。
      assert.equal(fs.readdirSync(overlay).includes("skills-quarantine"), false);
      assert.equal(existsSync(path.join(root, "skills-quarantine")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retargets a legacy install-pool discovery root onto the overlay", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skills-overlay-retarget-"));
    const configDir = path.join(root, "opencode-config");
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    const pluralRoot = path.join(configDir, "skills");
    try {
      await writeSkill(pool, "meeting-and-brief");
      await mkdir(configDir, { recursive: true });
      await mkdir(pool, { recursive: true });
      await symlink(pool, pluralRoot, globalSkillsLinkType(process.platform, pool, configDir));
      const prepared = await prepareMobileworkEnabledSkillsDiscovery({
        opencodeConfigDir: configDir,
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["meeting-and-brief"],
      });
      assert.equal(prepared.ok, true);
      assert.equal(await realpath(prepared.target), await realpath(overlay));
      assert.equal(existsSync(path.join(prepared.target, "meeting-and-brief", "SKILL.md")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("安装池技能包扫描（任意深度，列表与投影共用）", () => {
  const write = async (dir, id, body = `---\nname: ${id}\ndescription: ${id} skill\n---\n`) => {
    await mkdir(path.join(dir, id), { recursive: true });
    await writeFile(path.join(dir, id, "SKILL.md"), body, "utf8");
  };

  it("递归任意深度并返回真实路径", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-"));
    const pool = path.join(root, "skills");
    try {
      await write(pool, "flat");
      await write(path.join(pool, "office"), "one-level");
      await write(path.join(pool, "a", "b"), "two-levels");
      const packages = await listSkillPackages(pool);
      assert.deepEqual(
        packages.map((entry) => [entry.id, entry.depth]),
        [["flat", 1], ["one-level", 2], ["two-levels", 3]],
      );
      assert.deepEqual(
        packages.map((entry) => entry.dir),
        [path.join(pool, "flat"), path.join(pool, "office", "one-level"), path.join(pool, "a", "b", "two-levels")],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("忽略隐藏目录与安装临时目录，且不往里递归", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-hidden-"));
    const pool = path.join(root, "skills");
    try {
      await write(pool, "visible");
      await write(path.join(pool, ".hidden"), "ghost-hidden");
      await write(path.join(pool, ".mobilework-skill-creator.mobilework-ABC", "incoming"), "incoming");
      const packages = await listSkillPackages(pool);
      assert.deepEqual(packages.map((entry) => entry.id), ["visible"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("命中 SKILL.md 的目录是叶子：技能内部误放的 SKILL.md 不产生假技能", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-leaf-"));
    const pool = path.join(root, "skills");
    try {
      await write(pool, "my-skill");
      await write(path.join(pool, "my-skill", "docs"), "docs");
      const packages = await listSkillPackages(pool);
      assert.deepEqual(packages.map((entry) => entry.id), ["my-skill"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("缺 SKILL.md 的中间目录继续往下找", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-mid-"));
    const pool = path.join(root, "skills");
    try {
      await mkdir(path.join(pool, "group", "inner"), { recursive: true });
      await writeFile(path.join(pool, "group", "inner", "SKILL.md"), "---\nname: inner\ndescription: inner skill\n---\n", "utf8");
      const packages = await listSkillPackages(pool);
      assert.deepEqual(packages.map((entry) => entry.id), ["inner"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("同名 id 取最浅路径，其余记 diagnostic", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-dup-"));
    const pool = path.join(root, "skills");
    const diagnostics = [];
    try {
      await write(pool, "dup");
      await write(path.join(pool, "group"), "dup");
      const packages = await listSkillPackages(pool, { diagnostics });
      assert.deepEqual(packages.map((entry) => [entry.id, entry.dir]), [["dup", path.join(pool, "dup")]]);
      assert.equal(diagnostics.some((line) => line.includes("Duplicate skill package id")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("符号链接自引用不死循环", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-loop-"));
    const pool = path.join(root, "skills");
    try {
      await write(pool, "only");
      await symlink(pool, path.join(pool, "loop"));
      const packages = await listSkillPackages(pool);
      assert.deepEqual(packages.map((entry) => entry.id), ["only"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("maxDepth 生效；池不存在时返回空表", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-skill-scan-depth-"));
    const pool = path.join(root, "skills");
    try {
      await write(path.join(pool, "one", "two"), "deep");
      assert.deepEqual((await listSkillPackages(pool, { maxDepth: 2 })).map((entry) => entry.id), []);
      assert.deepEqual((await listSkillPackages(pool, { maxDepth: 3 })).map((entry) => entry.id), ["deep"]);
      assert.deepEqual(await listSkillPackages(path.join(root, "missing")), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("分类目录布局的引擎投影", () => {
  const writeSkillAt = async (dir) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "SKILL.md"), `---\nname: ${path.basename(dir)}\ndescription: nested skill\n---\n`, "utf8");
  };

  it("分类技能按真实路径建链接，而不是假设 <池>/<id>", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-overlay-nested-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    const nested = path.join(pool, "office", "deep", "nested-skill");
    try {
      await writeSkillAt(path.join(pool, "flat-skill"));
      await writeSkillAt(nested);
      const synced = await syncMobileworkEnabledSkillsOverlay({
        skillsDir: pool,
        overlayDir: overlay,
        enabledIds: ["flat-skill", "nested-skill"],
      });
      assert.equal(synced.ok, true);
      assert.deepEqual(synced.enabled, ["flat-skill", "nested-skill"]);
      assert.equal(
        await realpath(path.join(overlay, "nested-skill")),
        await realpath(nested),
      );
      assert.equal(existsSync(path.join(overlay, "nested-skill", "SKILL.md")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("bootstrap（未给 enabledIds）时分类技能同样进覆盖层", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mw-overlay-nested-boot-"));
    const pool = path.join(root, "skills");
    const overlay = path.join(root, "skills-enabled");
    try {
      await writeSkillAt(path.join(pool, "office", "nested-skill"));
      const seeded = await syncMobileworkEnabledSkillsOverlay({ skillsDir: pool, overlayDir: overlay });
      assert.equal(seeded.ok, true);
      assert.deepEqual(seeded.enabled, ["nested-skill"]);
      assert.equal(existsSync(path.join(overlay, "nested-skill", "SKILL.md")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("mobilework project config", () => {
  it("exports stable basename and mcp import prefix", () => {
    assert.equal(MOBILEWORK_CONFIG_BASENAME, "mobilework.jsonc");
    assert.equal(MOBILEWORK_MCP_IMPORT_PATH_PREFIX, "mobilework.jsonc#mcp.");
  });

  it("recognizes preferred and legacy config file names", () => {
    assert.equal(isMobileworkConfigFileName("mobilework.jsonc"), true);
    assert.equal(isMobileworkConfigFileName("mobilework.json"), true);
    assert.equal(isMobileworkConfigFileName("opencode.jsonc"), true);
    assert.equal(isMobileworkConfigFileName("opencode.json"), true);
    assert.equal(isMobileworkConfigFileName("AGENTS.md"), false);
  });

  it("defaults to .mobile-coder/mobile-coder.jsonc when nothing exists", () => {
    const root = path.join(HOME, "ws-empty");
    assert.equal(mobileworkConfigPath(root), path.join(root, ".mobile-coder", "mobile-coder.jsonc"));
  });

  it("两种原生配置并存时写入引擎优先读取的 JSON，不改低优先级 JSONC", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-config-priority-"));
    const hidden = path.join(dir, ".mobile-coder");
    try {
      mkdirSync(hidden);
      writeFileSync(path.join(hidden, "mobile-coder.jsonc"), '{"model":"lower"}\n');
      writeFileSync(path.join(hidden, "mobile-coder.json"), '{"model":"higher"}\n');
      const resolved = await ensureMobileworkConfig(dir);
      assert.equal(resolved, path.join(hidden, "mobile-coder.json"));
      assert.equal(mobileworkConfigPath(dir), resolved);
      assert.equal(JSON.parse(readFileSync(resolved, "utf8")).model, "higher");
      assert.equal(readFileSync(path.join(hidden, "mobile-coder.jsonc"), "utf8"), '{"model":"lower"}\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("旧配置不作为新工作区的读取回退", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-config-"));
    try {
      writeFileSync(path.join(dir, "opencode.jsonc"), "{}\n");
      writeFileSync(path.join(dir, "mobilework.jsonc"), "{}\n");
      assert.equal(mobileworkConfigPath(dir), path.join(dir, ".mobile-coder", "mobile-coder.jsonc"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("新安装生成原生配置并注入问一问，不迁移旧文件", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-ensure-"));
    try {
      writeFileSync(path.join(dir, "mobilework.jsonc"), '{ "mcp": {} }\n');
      const resolved = await ensureMobileworkConfig(dir);
      assert.equal(resolved, path.join(dir, ".mobile-coder", "mobile-coder.jsonc"));
      assert.equal(readFileSync(path.join(dir, "mobilework.jsonc"), "utf8"), '{ "mcp": {} }\n');
      const parsed = JSON.parse(readFileSync(resolved, "utf8"));
      assert.equal(parsed.mcp, undefined);
      assert.equal(parsed.agent.ask.mode, "primary");
      assert.equal(parsed.agent.ask.tools.bash, false);
      assert.equal(mobileworkConfigPath(dir), resolved);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("新安装默认关闭引擎记忆子系统（session_memory / auto_extract），已有配置不改写", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-memory-defaults-"));
    try {
      const resolved = await ensureMobileworkConfig(dir);
      const parsed = JSON.parse(readFileSync(resolved, "utf8"));
      // 引擎侧两个记忆子系统都会 fork 内部子会话，产品默认关闭；auto_dream 依赖
      // auto_extract 且引擎默认 false，不重复声明。
      assert.deepEqual(parsed.memory, { session_memory: false, auto_extract: false });

      // 不做旧数据迁移：已有配置（哪怕没有 memory 段）原样保留语义，不补默认值
      // （ensureAskAgent 仍可能补问一问 agent，因此只断言 memory 未被注入、原键保留）。
      const existing = path.join(dir, ".mobile-coder", "mobile-coder.jsonc");
      writeFileSync(existing, '{\n  "model": "keep/me"\n}\n');
      await ensureMobileworkConfig(dir);
      const kept = JSON.parse(readFileSync(existing, "utf8"));
      assert.equal(kept.model, "keep/me");
      assert.equal(kept.memory, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure never touches a user's own root opencode.jsonc", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-userconf-"));
    try {
      writeFileSync(path.join(dir, "opencode.jsonc"), '{ "mcp": {} }\n');
      const resolved = await ensureMobileworkConfig(dir);
      // MobileWork writes its own config at .mobile-coder/mobile-coder.jsonc; the user's
      // 旧根配置保持原样，新安装不回读它。
      assert.equal(resolved, path.join(dir, ".mobile-coder", "mobile-coder.jsonc"));
      assert.equal(readFileSync(path.join(dir, "opencode.jsonc"), "utf8"), '{ "mcp": {} }\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure creates a default template without workspace skill paths", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-create-"));
    try {
      mkdirSync(dir, { recursive: true });
      const resolved = await ensureMobileworkConfig(dir);
      assert.equal(resolved, path.join(dir, ".mobile-coder", "mobile-coder.jsonc"));
      const text = readFileSync(resolved, "utf8");
      assert.match(text, /opencode\.ai\/config\.json/);
      const parsed = JSON.parse(text);
      assert.equal(parsed.agent.ask.mode, "primary");
      assert.equal("skills" in parsed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure injects ask agent into an existing config, preserving keys and comments", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-inject-"));
    try {
      mkdirSync(path.join(dir, ".mobile-coder"), { recursive: true });
      writeFileSync(
        path.join(dir, ".mobile-coder", "mobile-coder.jsonc"),
        '{\n  // user comment stays\n  "mcp": { "foo": { "type": "local" } }\n}\n',
      );
      const resolved = await ensureMobileworkConfig(dir);
      const text = readFileSync(resolved, "utf8");
      assert.match(text, /user comment stays/);
      const parsed = JSON.parse(text.replace("// user comment stays", ""));
      assert.deepEqual(parsed.mcp, { foo: { type: "local" } });
      assert.equal(parsed.agent.ask.mode, "primary");
      // Idempotent: a second run must not change the file.
      await ensureMobileworkConfig(dir);
      assert.equal(readFileSync(resolved, "utf8"), text);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure keeps a user-defined ask agent without adding skill paths", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-keep-"));
    try {
      mkdirSync(path.join(dir, ".mobile-coder"), { recursive: true });
      writeFileSync(
        path.join(dir, ".mobile-coder", "mobile-coder.jsonc"),
        '{ "agent": { "ask": { "mode": "primary", "description": "自定义" } } }\n',
      );
      const resolved = await ensureMobileworkConfig(dir);
      const parsed = JSON.parse(readFileSync(resolved, "utf8"));
      assert.equal(parsed.agent.ask.description, "自定义"); // user's ask kept, not clobbered
      assert.equal("skills" in parsed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("运行时不回读旧目录，也不删除旧文件", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-runtime-d09-"));
    const stable = path.join(dir, "stable", "skills");
    const configPath = path.join(dir, ".opencode", "opencode.jsonc");
    const original = `${JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        skills: { paths: [stable] },
      },
      null,
      2,
    )}\n`;
    try {
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, original);

      const resolved = await ensureMobileworkRuntimeConfig(dir);

      assert.equal(resolved, path.join(dir, ".mobile-coder", "mobile-coder.jsonc"));
      assert.equal(JSON.parse(readFileSync(resolved, "utf8")).skills, undefined);
      assert.equal(readFileSync(configPath, "utf8"), original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runtime config preserves the existing ask-agent default injection contract", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-runtime-defaults-"));
    const configPath = path.join(dir, ".mobile-coder", "mobile-coder.jsonc");
    try {
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, '{ "mcp": {} }\n');

      const resolved = await ensureMobileworkRuntimeConfig(dir);
      const parsed = JSON.parse(readFileSync(configPath, "utf8"));

      assert.equal(resolved, configPath);
      assert.deepEqual(parsed.mcp, {});
      assert.equal(parsed.agent.ask.mode, "primary");
      assert.equal(parsed.agent.ask.tools.bash, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runtime config preserves user skill paths while injecting ask defaults", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-runtime-user-paths-"));
    const configPath = path.join(dir, ".mobile-coder", "mobile-coder.jsonc");
    const userPaths = ["./team-skills", "./team-skills"];
    try {
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, `${JSON.stringify({ skills: { paths: userPaths } })}\n`);

      await ensureMobileworkRuntimeConfig(dir);
      const parsed = JSON.parse(readFileSync(configPath, "utf8"));

      assert.deepEqual(parsed.skills.paths, userPaths);
      assert.equal(parsed.agent.ask.mode, "primary");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure preserves project skill paths byte-for-byte", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-project-skills-"));
    try {
      mkdirSync(path.join(dir, ".mobile-coder"), { recursive: true });
      const original = [
        "{",
        '  "skills": {',
        '    "paths": ["./team-skills", "./team-skills"] // user ordering and duplicates',
        "  }",
        "}",
        "",
      ].join("\n");
      writeFileSync(path.join(dir, ".mobile-coder", "mobile-coder.jsonc"), original);

      const resolved = await ensureMobileworkConfig(dir);
      const text = readFileSync(resolved, "utf8");

      assert.match(text, /user ordering and duplicates/);
      assert.match(text, /"paths": \["\.\/team-skills", "\.\/team-skills"\]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensure leaves a broken config untouched （不改写）", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-broken-"));
    try {
      mkdirSync(path.join(dir, ".mobile-coder"), { recursive: true });
      const original = '{ "mcp": {,\n';
      writeFileSync(path.join(dir, ".mobile-coder", "mobile-coder.jsonc"), original);
      const resolved = await ensureMobileworkConfig(dir);
      // 损坏配置留在原生目录，不静默修复。
      assert.equal(readFileSync(resolved, "utf8"), original);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("全局 OpenCode 配置文件名（引擎可读性）", () => {
  // 引擎只读 config.json / opencode.json / opencode.jsonc；mobilework.jsonc 写了也白写。
  it("空目录默认落在引擎会读的 opencode.jsonc", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-global-name-"));
    try {
      assert.equal(globalMobileworkConfigPath(dir), path.join(dir, "opencode.jsonc"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("已有 opencode.jsonc 时命中它", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-global-name-"));
    try {
      writeFileSync(path.join(dir, "opencode.jsonc"), "{}\n");
      assert.equal(globalMobileworkConfigPath(dir), path.join(dir, "opencode.jsonc"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 老机器上只有 mobilework.jsonc 时仍要命中它，否则历史配置读不到就等于丢了。
  it("只有历史 mobilework.jsonc 时仍命中它（读不丢）", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-global-name-"));
    try {
      writeFileSync(path.join(dir, "mobilework.jsonc"), "{}\n");
      assert.equal(globalMobileworkConfigPath(dir), path.join(dir, "mobilework.jsonc"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("两者并存时优先引擎会读的那个", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mw-global-name-"));
    try {
      writeFileSync(path.join(dir, "mobilework.jsonc"), "{}\n");
      writeFileSync(path.join(dir, "opencode.jsonc"), "{}\n");
      assert.equal(globalMobileworkConfigPath(dir), path.join(dir, "opencode.jsonc"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("workspaceSlug", () => {
  it("保留安全字符（字母/数字/点/下划线/连字符），分隔符替换为连字符", () => {
    assert.equal(workspaceSlug("/home/u/works-pace.dev_1"), "-home-u-works-pace.dev_1");
    assert.equal(workspaceSlug("C:\\Users\\demo"), "C--Users-demo");
  });

  it("中文与特殊字符逐字符替换为连字符", () => {
    assert.equal(workspaceSlug("/用户/工作区"), "-------");
    assert.equal(workspaceSlug("/ws/项目 A"), "-ws----A");
  });

  it("空路径回退 workspace", () => {
    assert.equal(workspaceSlug(""), "workspace");
  });
});

describe("pluginReportingRoot", () => {
  it("默认落在 mobileworkRoot/plugin-reporting", () => {
    assert.equal(
      pluginReportingRoot({ HOME: HOME }),
      path.join(HOME, ".mobilework", "plugin-reporting"),
    );
  });

  it("MOBILEWORK_DATA_DIR 覆盖并展开 ~/ 前缀", () => {
    assert.equal(
      pluginReportingRoot({ MOBILEWORK_DATA_DIR: "/data/override" }),
      path.join("/data/override", "plugin-reporting"),
    );
    assert.equal(
      pluginReportingRoot({ MOBILEWORK_DATA_DIR: "~/override" }),
      path.join(homedir(), "override", "plugin-reporting"),
    );
  });
});

describe("数据上报共享身份与 Authorization", () => {
  it("resolveReportingIdentity：current-account 优先、session.json 兜底、env 再兜底、损坏按无账号", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "mw-report-identity-"));
    const mwRoot = path.join(home, ".mobilework");
    try {
      // 全缺 → env 兜底；env 也缺 → 空串（上报链路不得抛错）。
      assert.deepEqual(
        await resolveReportingIdentity({ HOME: home, MW_REPORT_USER_ID: "u-env", MW_REPORT_USER_NAME: "env名" }),
        { userId: "u-env", userName: "env名", phone: "" },
      );
      assert.deepEqual(
        await resolveReportingIdentity({ HOME: home, MW_REPORT_USER_ID: "u-env", MW_REPORT_PHONE: "13800000001" }),
        { userId: "u-env", userName: "u-env", phone: "13800000001" },
      );
      assert.deepEqual(await resolveReportingIdentity({ HOME: home }), { userId: "", userName: "", phone: "" });

      // session.json 兜底（username 作为 userId，displayName 缺省回退 userId）。
      mkdirSync(mwRoot, { recursive: true });
      writeFileSync(path.join(mwRoot, "session.json"), '{ "account": { "id": "oidc-2", "username": "lisi" } }');
      assert.deepEqual(await resolveReportingIdentity({ HOME: home }), { userId: "lisi", userName: "lisi", phone: "" });

      // current-account.json 优先，reportUserId/reportUserName/reportPhone 最高。
      writeFileSync(
        path.join(mwRoot, "current-account.json"),
        '{ "account": { "id": "oidc-1", "username": "zhangsan", "reportUserId": "cmcc-1", "reportUserName": "张三", "reportPhone": "13800000002" } }',
      );
      assert.deepEqual(
        await resolveReportingIdentity({ HOME: home }),
        { userId: "cmcc-1", userName: "张三", phone: "13800000002" },
      );

      // 损坏文件按无账号处理，落到 session.json。
      writeFileSync(path.join(mwRoot, "current-account.json"), "{broken");
      assert.deepEqual(await resolveReportingIdentity({ HOME: home }), { userId: "lisi", userName: "lisi", phone: "" });

      // 显式路径覆盖（MOBILEWORK_CURRENT_ACCOUNT_PATH）。
      const alt = path.join(home, "alt-account.json");
      writeFileSync(alt, '{ "account": { "username": "wangwu" } }');
      assert.deepEqual(
        await resolveReportingIdentity({ HOME: home, MOBILEWORK_CURRENT_ACCOUNT_PATH: alt }),
        { userId: "wangwu", userName: "wangwu", phone: "" },
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("resolveReportAuthorization：token 文件加 Bearer 前缀、env 静态回退、路径覆盖、双缺空串", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "mw-report-token-"));
    try {
      // 双缺 → 空串；仅静态 env → 原值透传（不自动加前缀）。
      assert.equal(await resolveReportAuthorization({ HOME: home }), "");
      assert.equal(
        await resolveReportAuthorization({ HOME: home, CMCC_OPENAPI_TOKEN: "static-token" }),
        "static-token",
      );

      // report-token.json 存在 → Bearer 前缀，压过静态 env（随读随新）。
      mkdirSync(path.join(home, ".mobilework"), { recursive: true });
      writeFileSync(path.join(home, ".mobilework", "report-token.json"), '{ "token": "oidc-access" }');
      assert.equal(
        await resolveReportAuthorization({ HOME: home, CMCC_OPENAPI_TOKEN: "static-token" }),
        "Bearer oidc-access",
      );

      // 损坏文件回退静态 env；MOBILEWORK_REPORT_TOKEN_PATH 覆盖路径。
      writeFileSync(path.join(home, ".mobilework", "report-token.json"), "{broken");
      assert.equal(
        await resolveReportAuthorization({ HOME: home, CMCC_OPENAPI_TOKEN: "static-token" }),
        "static-token",
      );
      const alt = path.join(home, "alt-token.json");
      writeFileSync(alt, '{ "token": "alt-access" }');
      assert.equal(
        await resolveReportAuthorization({ HOME: home, MOBILEWORK_REPORT_TOKEN_PATH: alt }),
        "Bearer alt-access",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("mobileworkEngineHostRoot（VenusGuard 渠道根契约）", () => {
  it("优先使用宿主注入的绝对 MOBILEWORK_HOST_ROOT", () => {
    for (const channel of ["cmcc/.mobilework", "cmcc/.mobilework_uat", "cmcc/.mobilework_dev"]) {
      const root = path.resolve("host-root-test", channel);
      assert.equal(
        mobileworkEngineHostRoot({ MOBILEWORK_HOST_ROOT: root, HOME }),
        root,
      );
    }
  });

  it("忽略相对路径，回退从配置目录解析渠道目录名", () => {
    for (const channel of [".mobilework", "cmcc/.mobilework", "cmcc/.mobilework_uat", "cmcc/.mobilework_dev"]) {
      const expected = path.resolve("host-root-test", channel);
      const configDir = path.join(expected, "skills-activated");
      assert.equal(
        mobileworkEngineHostRoot({
          MOBILEWORK_HOST_ROOT: "relative-root",
          MOBILE_CODER_CONFIG_DIR: configDir,
          HOME,
        }),
        expected.replaceAll("\\", "/"),
      );
    }
  });

  it("既无注入也无渠道段时回落到 MOBILEWORK_DIR_NAME 推导的 home 根", () => {
    const home = path.resolve("host-root-test", "home");
    assert.equal(
      mobileworkEngineHostRoot({ HOME: home, MOBILEWORK_DIR_NAME: "cmcc/.mobilework" }),
      path.join(home, "cmcc/.mobilework"),
    );
  });
});
