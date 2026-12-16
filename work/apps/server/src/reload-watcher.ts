import { serverEnvironment } from "./server-file-scope.js";
import { existsSync, mkdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { mobileCoderProjectDir, mobileworkConfigPath, MOBILE_CODER_PROJECT_DIR_NAME, globalMobileworkConfigPath, isMobileworkConfigFileName, mobileworkSkillsDir } from "@openwork/mobilework-paths";

import type { ReloadEventStore } from "./events.js";
import { computeReloadFingerprint, fingerprintedReloadReasons, shouldSkipDir } from "./reload-fingerprint.js";
import type { ReloadReason, ReloadTrigger, ServerConfig, WorkspaceInfo } from "./types.js";

type LogLevel = "info" | "warn" | "error";

type Logger = {
  log: (level: LogLevel, message: string, attributes?: Record<string, unknown>) => void;
};

type DirectoryTreeWatcher = {
  scheduleRescan: (options?: { reset?: boolean }) => void;
  /** Run a scan now and wait for it, instead of waiting out the debounce. */
  rescanNow: () => Promise<void>;
  close: () => void;
};

type WorkspaceReloadWatcher = {
  refreshBaseline: (reasons?: ReloadReason[]) => Promise<void>;
  close: () => void;
};

type SharedSkillsWatcher = {
  refreshBaseline: () => Promise<void>;
  close: () => void;
};

const workspaceFingerprintedReloadReasons: ReloadReason[] = fingerprintedReloadReasons;

export function startReloadWatchers(input: {
  config: ServerConfig;
  reloadEvents: ReloadEventStore;
  logger?: Logger | null;
  debounceMs?: number;
  onSharedSkillsChanged?: () => void | Promise<void>;
}): { close: () => void; refreshWorkspace: (workspaceId: string, reasons?: ReloadReason[]) => Promise<void> } {
  const { config, reloadEvents } = input;
  const logger = input.logger ?? null;
  const debounceMs = typeof input.debounceMs === "number" ? input.debounceMs : 750;

  const workspaceWatchers = new Map<string, WorkspaceReloadWatcher>();
  let closed = false;
  const sharedSkillsWatcher = startSharedSkillsWatcher({
    logger,
    debounceMs,
    onSharedSkillsChanged: input.onSharedSkillsChanged,
  });

  for (const workspace of config.workspaces) {
    try {
      const watcher = startWorkspaceReloadWatcher({ workspace, reloadEvents, logger, debounceMs });
      workspaceWatchers.set(workspace.id, watcher);
    } catch (error) {
      logger?.log("warn", "Reload watcher failed to start", {
        workspaceId: workspace.id,
        workspacePath: workspace.path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (config.workspaces.length) {
    logger?.log("info", `Reload watcher enabled (${config.workspaces.length})`, {
      workspaceCount: config.workspaces.length,
    });
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      for (const watcher of workspaceWatchers.values()) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
      }
      workspaceWatchers.clear();
      sharedSkillsWatcher.close();
    },
    refreshWorkspace: async (workspaceId: string, reasons?: ReloadReason[]) => {
      if (closed) return;
      if (reasons === undefined || reasons.includes("skills")) {
        await sharedSkillsWatcher.refreshBaseline();
      }
      await workspaceWatchers.get(workspaceId)?.refreshBaseline(reasons?.filter((reason) => reason !== "skills"));
    },
  };
}

function startSharedSkillsWatcher(input: {
  logger: Logger | null;
  debounceMs: number;
  onSharedSkillsChanged?: () => void | Promise<void>;
}): SharedSkillsWatcher {
  const { logger, debounceMs, onSharedSkillsChanged } = input;
  const rootDir = resolve(mobileworkSkillsDir(undefined, serverEnvironment()));
  let sharedBaseline: string | undefined;
  let closed = false;
  let generation = 0;
  let pendingCheck: { timer: ReturnType<typeof setTimeout>; trigger?: ReloadTrigger } | null = null;

  try {
    mkdirSync(rootDir, { recursive: true });
  } catch (error) {
    logger?.log("warn", "Reload watcher shared skills directory failed", {
      path: rootDir,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const refreshBaseline = async () => {
    if (closed) return;
    const currentGeneration = generation;
    await tree.rescanNow();
    if (closed || generation !== currentGeneration) return;
    const fingerprint = await computeReloadFingerprint(rootDir, "skills");
    if (closed || generation !== currentGeneration) return;
    sharedBaseline = fingerprint;
  };

  const checkSkills = async (trigger?: ReloadTrigger) => {
    if (closed) return;
    const currentGeneration = generation;
    const current = await computeReloadFingerprint(rootDir, "skills");
    if (closed || generation !== currentGeneration) return;
    const sharedSkillsChanged = sharedBaseline !== undefined && sharedBaseline !== current;
    sharedBaseline = current;
    if (sharedSkillsChanged && onSharedSkillsChanged) {
      try {
        await onSharedSkillsChanged();
      } catch (error) {
        logger?.log("warn", "Skill publication failed after shared skills change", {
          path: rootDir,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const scheduleCheck = (trigger?: ReloadTrigger) => {
    if (closed) return;
    if (pendingCheck) clearTimeout(pendingCheck.timer);
    const timer = setTimeout(() => {
      const pending = pendingCheck;
      pendingCheck = null;
      void checkSkills(pending?.trigger ?? trigger);
    }, debounceMs);
    pendingCheck = { timer, trigger };
  };

  const tree = createDirectoryTreeWatcher({
    rootDir,
    reason: "skills",
    triggerType: "skill",
    logger,
    watchParentForRoot: true,
    onChange: scheduleCheck,
  });
  tree.scheduleRescan();
  void refreshBaseline();

  return {
    refreshBaseline,
    close: () => {
      if (closed) return;
      closed = true;
      generation += 1;
      if (pendingCheck) clearTimeout(pendingCheck.timer);
      pendingCheck = null;
      tree.close();
    },
  };
}

function startWorkspaceReloadWatcher(input: {
  workspace: WorkspaceInfo;
  reloadEvents: ReloadEventStore;
  logger: Logger | null;
  debounceMs: number;
}): WorkspaceReloadWatcher {
  const { workspace, reloadEvents, logger, debounceMs } = input;
  const root = resolve(workspace.path);
  const opencodeRoot = mobileCoderProjectDir(root);

  const trees: DirectoryTreeWatcher[] = [];
  const baselines = new Map<ReloadReason, string>();
  const pendingChecks = new Map<ReloadReason, { timer: ReturnType<typeof setTimeout>; trigger?: ReloadTrigger }>();

  let closed = false;
  let generation = 0;
  let rootWatcher: FSWatcher | null = null;
  let opencodeRootWatcher: FSWatcher | null = null;

  const closeAll = () => {
    closed = true;
    generation += 1;
    for (const pending of pendingChecks.values()) {
      clearTimeout(pending.timer);
    }
    pendingChecks.clear();
    for (const tree of trees) {
      tree.close();
    }
    rootWatcher?.close();
    opencodeRootWatcher?.close();
  };

  const refreshBaseline = async (reasons: ReloadReason[] = workspaceFingerprintedReloadReasons) => {
    if (closed) return;
    const currentGeneration = generation;
    for (const reason of reasons) {
      if (!workspaceFingerprintedReloadReasons.includes(reason)) continue;
      const fingerprint = await computeReloadFingerprint(root, reason);
      if (closed || generation !== currentGeneration) return;
      baselines.set(reason, fingerprint);
    }
  };

  const checkReason = async (reason: ReloadReason, trigger?: ReloadTrigger) => {
    if (closed) return;
    if (!workspaceFingerprintedReloadReasons.includes(reason)) return;

    const currentGeneration = generation;
    const current = await computeReloadFingerprint(root, reason);
    if (closed || generation !== currentGeneration) return;
    const previous = baselines.get(reason);
    baselines.set(reason, current);

    if (previous === undefined || previous === current) return;
    reloadEvents.recordDebounced(workspace.id, reason, trigger, debounceMs);
  };

  const scheduleReasonCheck = (reason: ReloadReason, trigger?: ReloadTrigger) => {
    if (closed) return;
    if (!workspaceFingerprintedReloadReasons.includes(reason)) return;

    const existing = pendingChecks.get(reason);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      const pending = pendingChecks.get(reason);
      pendingChecks.delete(reason);
      void checkReason(reason, pending?.trigger ?? trigger);
    }, debounceMs);
    pendingChecks.set(reason, { timer, trigger });
  };

  const ensureOpencodeRootWatcher = () => {
    if (!existsSync(opencodeRoot)) {
      opencodeRootWatcher?.close();
      opencodeRootWatcher = null;
      return;
    }
    if (opencodeRootWatcher) return;

    try {
      opencodeRootWatcher = watch(
        opencodeRoot,
        { persistent: false },
        (_eventType, filename) => {
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          if (!name) {
            const candidate = mobileworkConfigPath(root);
            const inferredConfigPath = existsSync(candidate) ? candidate : null;
            scheduleReasonCheck("config", inferredConfigPath
              ? { type: "config", name: basename(inferredConfigPath), action: "updated", path: inferredConfigPath }
              : undefined);
            for (const tree of trees) tree.scheduleRescan();
            return;
          }

          if (isMobileworkConfigFileName(name)) {
            scheduleReasonCheck("config", {
              type: "config",
              name,
              action: "updated",
              path: join(opencodeRoot, name),
            });
            return;
          }

          if (name === "skills" || name === "commands" || name === "plugins" || name === "agents" || name === "agent") {
            for (const tree of trees) tree.scheduleRescan();
          }
        },
      );
      opencodeRootWatcher.on("error", (error) => {
        logger?.log("warn", "Reload watcher .mobile-coder error", {
          workspaceId: workspace.id,
          workspacePath: root,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger?.log("warn", "Reload watcher .mobile-coder failed", {
        workspaceId: workspace.id,
        workspacePath: root,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // Watch the workspace root for top-level config files.
  if (existsSync(root)) {
    try {
      rootWatcher = watch(
        root,
        { persistent: false },
        (_eventType, filename) => {
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          if (!name) {
            scheduleReasonCheck("config");
            scheduleReasonCheck("agents");
            for (const tree of trees) tree.scheduleRescan();
            return;
          }

          if (isMobileworkConfigFileName(name)) {
            scheduleReasonCheck("config", {
              type: "config",
              name,
              action: "updated",
              path: join(root, name),
            });
            return;
          }

          if (name === "AGENTS.md") {
            scheduleReasonCheck("agents", {
              type: "agent",
              action: "updated",
              path: join(root, name),
            });
            return;
          }

          // 引擎目录创建或移除后重新扫描相关资源。
          if (name === MOBILE_CODER_PROJECT_DIR_NAME) {
            ensureOpencodeRootWatcher();
            scheduleReasonCheck("config");
            for (const tree of trees) tree.scheduleRescan();
          }
        },
      );
      rootWatcher.on("error", (error) => {
        logger?.log("warn", "Reload watcher root error", {
          workspaceId: workspace.id,
          workspacePath: root,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger?.log("warn", "Reload watcher root failed", {
        workspaceId: workspace.id,
        workspacePath: root,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  ensureOpencodeRootWatcher();

  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "commands"),
      workspace,
      reason: "commands",
      triggerType: "command",
      logger,
      onChange: (trigger) => scheduleReasonCheck("commands", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "plugins"),
      workspace,
      reason: "plugins",
      triggerType: "plugin",
      logger,
      onChange: (trigger) => scheduleReasonCheck("plugins", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "agents"),
      workspace,
      reason: "agents",
      triggerType: "agent",
      logger,
      onChange: (trigger) => scheduleReasonCheck("agents", trigger),
    }),
  );
  trees.push(
    createDirectoryTreeWatcher({
      rootDir: join(opencodeRoot, "agent"),
      workspace,
      reason: "agents",
      triggerType: "agent",
      logger,
      onChange: (trigger) => scheduleReasonCheck("agents", trigger),
    }),
  );

  // Kick off an initial scan so we start watching existing trees.
  for (const tree of trees) {
    tree.scheduleRescan();
  }
  void refreshBaseline();

  return { close: closeAll, refreshBaseline };
}

function createDirectoryTreeWatcher(input: {
  rootDir: string;
  workspace?: WorkspaceInfo;
  reason: ReloadReason;
  triggerType: ReloadTrigger["type"];
  logger: Logger | null;
  watchParentForRoot?: boolean;
  onChange: (trigger?: ReloadTrigger) => void;
}): DirectoryTreeWatcher {
  const { rootDir, workspace, reason, triggerType, logger, watchParentForRoot = false, onChange } = input;
  const resolvedRoot = resolve(rootDir);

  const watchers = new Map<string, FSWatcher>();
  let rootParentWatcher: FSWatcher | null = null;
  let closed = false;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let scanning = false;
  let rescanRequested = false;
  let resetRequested = false;
  let generation = 0;
  let resetGeneration = 0;

  /**
   * Identity, not just existence: replacing a directory (`rm -rf x && mv y x`)
   * leaves the path unchanged but gives it a new inode. Linux watches are bound
   * to the inode, so every watcher under the old tree goes deaf while `watchers`
   * still holds it — and `ensureWatcher` skips it as already-watched, so the
   * tree never recovers. macOS hides this because its watches are path-based.
   */
  const readRootIdentity = (): string | null => {
    try {
      const stats = statSync(resolvedRoot);
      return `${stats.dev}:${stats.ino}`;
    } catch {
      return null;
    }
  };
  let lastRootIdentity = readRootIdentity();

  const closeDirectoryWatchers = () => {
    for (const watcher of watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    watchers.clear();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    generation += 1;
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    closeDirectoryWatchers();
    rootParentWatcher?.close();
    rootParentWatcher = null;
  };

  const record = (path: string) => {
    const trigger: ReloadTrigger = {
      type: triggerType,
      action: "updated",
      path,
    };

    if (reason === "skills" || reason === "commands" || reason === "agents") {
      const rel = path.slice(resolvedRoot.length).replace(/^[/\\]+/, "");
      const name = rel.split(/[/\\]+/).filter(Boolean)[0] ?? "";
      if (name) {
        trigger.name = reason === "commands" ? name.replace(/\.md$/i, "") : name;
      }
    }

    onChange(trigger);
  };

  const shouldIgnoreEntry = (absPath: string) => {
    const base = basename(absPath);
    if (!base) return true;
    if (base === ".DS_Store" || base === "Thumbs.db") return true;
    if (base.startsWith(".") || base.endsWith("~") || base.endsWith(".tmp") || base.endsWith(".swp")) return true;
    return false;
  };

  const shouldRecordEntry = (absPath: string) => {
    if (shouldIgnoreEntry(absPath)) return false;
    const base = basename(absPath);
    if (triggerType === "skill") return true;
    if (triggerType === "command") return /\.md$/i.test(base);
    if (triggerType === "agent") return /\.(md|json|jsonc)$/i.test(base);
    return true;
  };

  const ensureWatcher = (dir: string, watcherGeneration: number) => {
    if (closed || generation !== watcherGeneration) return;
    if (watchers.has(dir)) return;
    try {
      const watcher = watch(
        dir,
        { persistent: false },
        (_eventType, filename) => {
          if (closed) return;
          const raw = filename ? filename.toString() : "";
          const name = raw.trim();
          const absPath = name ? join(dir, name) : dir;
          if (shouldRecordEntry(absPath)) {
            record(absPath);
          }
          scheduleRescan();
        },
      );
      watcher.on("error", (error) => {
        if (closed) return;
        logger?.log("warn", "Reload watcher dir error", {
          workspaceId: workspace?.id,
          workspacePath: workspace?.path,
          reason,
          dir,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      if (closed || generation !== watcherGeneration) {
        watcher.close();
        return;
      }
      watchers.set(dir, watcher);
    } catch (error) {
      logger?.log("warn", "Reload watcher dir failed", {
        workspaceId: workspace?.id,
        workspacePath: workspace?.path,
        reason,
        dir,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const scanDirs = async (scanGeneration: number, scanResetGeneration: number): Promise<Set<string> | null> => {
    const dirs = new Set<string>();
    const stack = [resolvedRoot];
    while (stack.length) {
      if (closed || generation !== scanGeneration || resetGeneration !== scanResetGeneration) return null;
      const dir = stack.pop();
      if (!dir) continue;
      dirs.add(dir);
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      if (closed || generation !== scanGeneration || resetGeneration !== scanResetGeneration) return null;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (shouldSkipDir(entry.name)) continue;
        stack.push(join(dir, entry.name));
      }
    }
    return dirs;
  };

  const scan = async () => {
    if (closed) return;
    if (scanning) {
      rescanRequested = true;
      return;
    }
    scanning = true;
    const scanGeneration = generation;
    const scanResetGeneration = resetGeneration;
    try {
      if (resetRequested) {
        resetRequested = false;
        closeDirectoryWatchers();
      }
      const identityNow = readRootIdentity();
      if (identityNow !== lastRootIdentity) {
        // Swapped in place (both sides present) — the paths below are unchanged,
        // so drop the watchers explicitly or ensureWatcher will keep the dead ones.
        if (identityNow !== null && lastRootIdentity !== null) closeDirectoryWatchers();
        lastRootIdentity = identityNow;
        onChange({ type: triggerType, action: "updated", path: resolvedRoot });
      }
      if (identityNow === null) {
        closeDirectoryWatchers();
        return;
      }

      const dirs = await scanDirs(scanGeneration, scanResetGeneration);
      if (!dirs || closed || generation !== scanGeneration || resetGeneration !== scanResetGeneration) return;
      for (const dir of dirs) {
        ensureWatcher(dir, scanGeneration);
      }
      for (const dir of Array.from(watchers.keys())) {
        if (!dirs.has(dir)) {
          const watcher = watchers.get(dir);
          try {
            watcher?.close();
          } catch {
            // ignore
          }
          watchers.delete(dir);
        }
      }
    } finally {
      scanning = false;
      if (rescanRequested && !closed) {
        rescanRequested = false;
        scheduleRescan();
      }
    }
  };

  const scheduleRescan = (options?: { reset?: boolean }) => {
    if (closed) return;
    if (options?.reset) {
      resetRequested = true;
      resetGeneration += 1;
    }
    if (scanning) {
      rescanRequested = true;
      return;
    }
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      void scan();
    }, 200);
  };

  if (watchParentForRoot) {
    const parentDir = dirname(resolvedRoot);
    const rootName = basename(resolvedRoot);
    try {
      rootParentWatcher = watch(parentDir, { persistent: false }, (_eventType, filename) => {
        const name = filename ? filename.toString().trim() : "";
        if (!name || name === rootName) {
          onChange({ type: triggerType, action: "updated", path: resolvedRoot });
          scheduleRescan({ reset: true });
        }
      });
      rootParentWatcher.on("error", (error) => {
        if (closed) return;
        logger?.log("warn", "Reload watcher root parent error", {
          workspaceId: workspace?.id,
          workspacePath: workspace?.path,
          reason,
          dir: parentDir,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger?.log("warn", "Reload watcher root parent failed", {
        workspaceId: workspace?.id,
        workspacePath: workspace?.path,
        reason,
        dir: parentDir,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const rescanNow = async () => {
    if (closed) return;
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    await scan();
  };

  return { scheduleRescan, rescanNow, close };
}
