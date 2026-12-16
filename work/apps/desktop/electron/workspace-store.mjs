import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { stableWorkspaceId } from "./workspace-registry.mjs";
import {
  globalMobileworkConfigPath,
  mobileworkConfigPath,
  mobileCoderProjectDir,
  mobileworkWorkspaceConfigPath,
  mobileworkSkillsDir,
} from "@openwork/mobilework-paths";
import { SKILL_NAME_PATTERN } from "@openwork/types/skill-metadata";

// ── Workspace registry & config/command/skill file store ───────────────
// 工作区登记表(openwork-workspaces.json)CRUD + opencode 配置/命令/技能文件操作,
// 从 main.mjs 整块拆出(零行为变化的纯代码搬运)。
// main.mjs 注入 desktopPaths(路径事实来源,见 desktop-path-context.mjs)、
// execResult(dispatch 共用的结果包装)、getRuntimeManager(懒取,打破与 IPC 装配的循环依赖)。
export function createWorkspaceStore({ desktopPaths, execResult, getRuntimeManager }) {
  const EMPTY_WORKSPACE_LIST = Object.freeze({
    selectedId: "",
    watchedId: null,
    activeId: null,
    workspaces: [],
  });

  function workspaceStatePath() {
    return path.join(desktopPaths.userDataDir, "openwork-workspaces.json");
  }

  // Tauri 时代的 Electron 专属工作区状态文件(旧 migrateLegacyElectronWorkspaceStateIfNeeded
  // 曾把它拷到 openwork-workspaces.json)。登记表退役后,它只作为
  // migrateLegacyWorkspaceRegistryToServerIfNeeded 的回退读取源。
  function legacyElectronWorkspaceStatePath() {
    return path.join(desktopPaths.userDataDir, "workspace-state.json");
  }

  function globalOpencodeRoot() {
    return process.env.MOBILE_CODER_CONFIG_DIR?.trim() || desktopPaths.runtime.opencodeConfigDir;
  }

  async function pathExists(targetPath) {
    try {
      await stat(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  async function isDirectory(targetPath) {
    try {
      return (await stat(targetPath)).isDirectory();
    } catch {
      return false;
    }
  }

  async function readJsonFile(targetPath, fallback) {
    try {
      const raw = await readFile(targetPath, "utf8");
      try {
        return JSON.parse(raw);
      } catch (error) {
        const recovered = parseFirstJsonObject(raw);
        if (recovered.ok) {
          console.warn(`[json] recovered ${targetPath} from trailing invalid data`, error);
          await writeJsonFileAtomic(targetPath, recovered.value);
          return recovered.value;
        }
        // 文件存在但 JSON 损坏且不可恢复:不得静默(B3)——告警后按 fallback 处理。
        console.warn(
          `[json] ${targetPath} is corrupt; falling back to defaults`,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    } catch {
      return fallback;
    }
  }

  function parseFirstJsonObject(raw) {
    let inString = false;
    let escaped = false;
    let depth = 0;
    let start = -1;

    for (let index = 0; index < raw.length; index += 1) {
      const char = raw[index];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === "\\") {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === "{") {
        if (depth === 0) start = index;
        depth += 1;
        continue;
      }
      if (char === "}") {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          try {
            return { ok: true, value: JSON.parse(raw.slice(start, index + 1)) };
          } catch {
            return { ok: false, value: null };
          }
        }
      }
    }

    return { ok: false, value: null };
  }

  async function writeJsonFileAtomic(outputPath, value) {
    const content = `${JSON.stringify(value, null, 2)}\n`;
    JSON.parse(content);
    await mkdir(path.dirname(outputPath), { recursive: true });
    const tempPath = `${outputPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, outputPath);
  }

  function sanitizeCommandName(raw) {
    const trimmed = String(raw ?? "").trim().replace(/^\/+/, "");
    if (!trimmed) return null;
    const safe = Array.from(trimmed)
      .filter((char) => /[A-Za-z0-9_-]/.test(char))
      .join("");
    return safe || null;
  }

  function escapeYamlScalar(value) {
    return JSON.stringify(String(value ?? ""));
  }

  function serializeCommandFrontmatter(command) {
    const template = String(command?.template ?? "").trim();
    if (!template) {
      throw new Error("command.template is required");
    }

    let output = "---\n";
    if (typeof command?.description === "string" && command.description.trim()) {
      output += `description: ${escapeYamlScalar(command.description.trim())}\n`;
    }
    if (typeof command?.agent === "string" && command.agent.trim()) {
      output += `agent: ${escapeYamlScalar(command.agent.trim())}\n`;
    }
    if (typeof command?.model === "string" && command.model.trim()) {
      output += `model: ${escapeYamlScalar(command.model.trim())}\n`;
    }
    if (command?.subtask === true) {
      output += "subtask: true\n";
    }
    output += `---\n\n${template}\n`;
    return output;
  }

  function validateSkillName(raw) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed || !SKILL_NAME_PATTERN.test(trimmed)) {
      throw new Error("skill name must be kebab-case");
    }
    return trimmed;
  }

  function defaultWorkspaceOpenworkConfig(workspacePath, preset = null) {
    return {
      version: 1,
      workspace: workspacePath
        ? {
            name: path.basename(workspacePath) || "Workspace",
            createdAt: Date.now(),
            preset: preset || null,
          }
        : null,
      authorizedRoots: workspacePath ? [workspacePath] : [],
      reload: null,
    };
  }

  function parseOpenworkWorkspaceIdFromUrl(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      const segments = url.pathname.split("/").filter(Boolean);
      const workspaceIndex = segments.indexOf("workspace");
      const legacyIndex = segments.indexOf("w");
      const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
      return mountIndex >= 0 && segments[mountIndex + 1]
        ? decodeURIComponent(segments[mountIndex + 1])
        : null;
    } catch {
      const match = raw.match(/\/(?:workspace|w)\/([^/?#]+)/);
      if (!match?.[1]) return null;
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    }
  }

  function stripOpenworkWorkspaceMount(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      const segments = url.pathname.split("/").filter(Boolean);
      const workspaceIndex = segments.indexOf("workspace");
      const legacyIndex = segments.indexOf("w");
      const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
      if (mountIndex >= 0 && segments[mountIndex + 1]) {
        const prefix = segments.slice(0, mountIndex).join("/");
        url.pathname = prefix ? `/${prefix}` : "/";
      }
      return url.toString().replace(/\/+$/, "");
    } catch {
      return raw.replace(/\/(?:workspace|w)\/[^/?#]+.*$/, "").replace(/\/+$/, "") || raw;
    }
  }

  function openworkRemoteWorkspaceId(hostUrl, workspaceId) {
    const remoteWorkspaceId = String(workspaceId ?? "").trim() || parseOpenworkWorkspaceIdFromUrl(hostUrl);
    if (remoteWorkspaceId) return `rem_${remoteWorkspaceId}`;
    return `rem_${createHash("sha256").update(`openwork::${hostUrl}`).digest("hex").slice(0, 12)}`;
  }

  async function readWorkspaceOpenworkConfig(workspacePath) {
    const openworkPath = mobileworkWorkspaceConfigPath(workspacePath);
    if (!(await pathExists(openworkPath))) {
      return defaultWorkspaceOpenworkConfig(workspacePath);
    }
    const raw = await readFile(openworkPath, "utf8");
    return JSON.parse(raw);
  }

  async function writeWorkspaceOpenworkConfig(workspacePath, config) {
    const openworkPath = mobileworkWorkspaceConfigPath(workspacePath);
    await mkdir(path.dirname(openworkPath), { recursive: true });
    await writeFile(openworkPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    return execResult(true, `Wrote ${openworkPath}`);
  }

  // 仅供一次性迁移 migrateLegacyWorkspaceRegistryToServerIfNeeded 使用
  // (含 openwork remote id 规范化与 rem_ 去重)。登记表已退役,不再回写。
  async function readWorkspaceState(sourcePath = workspaceStatePath()) {
    const state = await readJsonFile(sourcePath, EMPTY_WORKSPACE_LIST);
    const selectedId =
      typeof state?.selectedId === "string"
        ? state.selectedId
        : typeof state?.selectedWorkspaceId === "string"
          ? state.selectedWorkspaceId
          : typeof state?.activeId === "string"
            ? state.activeId
            : "";
    const watchedId =
      typeof state?.watchedId === "string"
        ? state.watchedId
        : typeof state?.watchedWorkspaceId === "string"
          ? state.watchedWorkspaceId
          : null;
    const activeId = typeof state?.activeId === "string" ? state.activeId : null;
    const workspaces = Array.isArray(state?.workspaces) ? state.workspaces : [];
    const idMap = new Map();
    const migratedWorkspaces = workspaces.map((entry) => {
      const workspace = entry && typeof entry === "object" ? entry : normalizeWorkspaceEntry(entry ?? {});
      if (workspace.workspaceType !== "remote" || workspace.remoteType !== "openwork") return workspace;

      const remoteWorkspaceId = String(workspace.openworkWorkspaceId ?? "").trim()
        || parseOpenworkWorkspaceIdFromUrl(workspace.openworkHostUrl)
        || parseOpenworkWorkspaceIdFromUrl(workspace.baseUrl);
      if (!remoteWorkspaceId) return workspace;

      const hostUrl = stripOpenworkWorkspaceMount(workspace.openworkHostUrl) || stripOpenworkWorkspaceMount(workspace.baseUrl);
      const nextId = openworkRemoteWorkspaceId(hostUrl ?? workspace.baseUrl, remoteWorkspaceId);
      idMap.set(workspace.id, nextId);
      const nextWorkspace = {
        ...workspace,
        id: nextId,
        baseUrl: hostUrl,
        openworkWorkspaceId: remoteWorkspaceId,
        openworkHostUrl: hostUrl,
      };
      return nextWorkspace;
    });
    // Older desktop state can contain multiple OpenWork remote entries that
    // normalize to the same `rem_<workspaceId>` after stripping worker mounts.
    // Collapse them here so React never receives duplicate workspace keys.
    const workspaceIndexById = new Map();
    const dedupedWorkspaces = [];
    for (const workspace of migratedWorkspaces) {
      const workspaceId = String(workspace?.id ?? "").trim();
      if (!workspaceId) {
        dedupedWorkspaces.push(workspace);
        continue;
      }
      const existingIndex = workspaceIndexById.get(workspaceId);
      if (existingIndex === undefined) {
        workspaceIndexById.set(workspaceId, dedupedWorkspaces.length);
        dedupedWorkspaces.push(workspace);
        continue;
      }
      // Keep the later entry: normal mutations replace-then-push refreshed
      // remote workspaces, and there is no persisted updatedAt to compare.
      dedupedWorkspaces[existingIndex] = workspace;
    }

    const nextState = {
      selectedId:
        idMap.get(selectedId) ?? selectedId,
      watchedId: watchedId ? idMap.get(watchedId) ?? watchedId : null,
      activeId: activeId ? idMap.get(activeId) ?? activeId : null,
      workspaces: dedupedWorkspaces,
    };

    return nextState;
  }

  // P2 Step2:桌面登记表已退役,本地工作区路径的唯一来源是运行时真实登记
  // (server.json + server-state + token-store,文件系统可读、不依赖 server 已启动)。
  async function listLocalWorkspacePaths() {
    let fromRuntime = [];
    try {
      fromRuntime = (await getRuntimeManager()?.listKnownWorkspacePaths?.()) ?? [];
    } catch {
      // 运行时未就绪或读失败时返回空(按「未登记」处理,与旧兜底语义一致)。
    }
    const seen = new Set();
    const merged = [];
    for (const workspacePath of [...fromRuntime]) {
      const value = String(workspacePath ?? "").trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      merged.push(value);
    }
    return merged;
  }

  // 桌面登记表(openwork-workspaces.json)退役迁移:把仅存于登记表的远程工作区
  // 条目(#1107 前经桌面 IPC 创建,server.json 不知道它们)一次性并入 server.json
  // (唯一权威),成功后把登记表文件改名留置(可人工回滚)。本地条目是 reconcile 时代
  // 的派生副本,不迁移。幂等:按 id 去重,无新增不写 server.json。
  // 必须在 embedded server 启动前执行:server 启动时把 server.json 读入内存,
  // 此后每次变更都从内存整写回该文件,直接改文件会被覆盖。
  async function migrateLegacyWorkspaceRegistryToServerIfNeeded(serverConfigPath) {
    const legacyPath = existsSync(workspaceStatePath())
      ? workspaceStatePath()
      : existsSync(legacyElectronWorkspaceStatePath())
        ? legacyElectronWorkspaceStatePath()
        : null;
    if (!legacyPath) return { migrated: 0, skipped: "no-legacy-registry" };
    const state = await readWorkspaceState(legacyPath);
    const remoteEntries = state.workspaces.filter((entry) => entry?.workspaceType === "remote");
    if (remoteEntries.length === 0) {
      await rename(legacyPath, `${legacyPath}.migrated`).catch(() => undefined);
      return { migrated: 0, skipped: "no-remote-entries" };
    }
    const parsed = await readJsonFile(serverConfigPath, null);
    const serverConfig = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    const serverWorkspaces = Array.isArray(serverConfig.workspaces) ? [...serverConfig.workspaces] : [];
    const existingIds = new Set(
      serverWorkspaces.map((entry) => String(entry?.id ?? "").trim()).filter(Boolean),
    );
    const additions = remoteEntries.filter((entry) => {
      const id = String(entry?.id ?? "").trim();
      return id && !existingIds.has(id);
    });
    if (additions.length > 0) {
      await writeJsonFileAtomic(serverConfigPath, {
        ...serverConfig,
        workspaces: [...serverWorkspaces, ...additions.map((entry) => ({ ...entry }))],
      });
      console.log(
        `[migration] moved ${additions.length} legacy remote workspace(s) into server.json (${additions.map((entry) => entry.id).join(", ")})`,
      );
    }
    await rename(legacyPath, `${legacyPath}.migrated`).catch((error) => {
      console.warn("[migration] legacy workspace registry rename failed", error);
    });
    return { migrated: additions.length, skipped: null };
  }

  function normalizeWorkspaceEntry(input) {
    return {
      id: String(input.id),
      name: String(input.name ?? "Workspace"),
      path: String(input.path ?? ""),
      preset: String(input.preset ?? "starter"),
      workspaceType: input.workspaceType === "remote" ? "remote" : "local",
      remoteType: input.remoteType ?? null,
      baseUrl: input.baseUrl ?? null,
      directory: input.directory ?? null,
      displayName: input.displayName ?? null,
      openworkHostUrl: input.openworkHostUrl ?? null,
      openworkToken: input.openworkToken ?? null,
      openworkClientToken: input.openworkClientToken ?? null,
      openworkHostToken: input.openworkHostToken ?? null,
      openworkWorkspaceId: input.openworkWorkspaceId ?? null,
      openworkWorkspaceName: input.openworkWorkspaceName ?? null,
      opencode: input.opencode ?? null,
      sandboxBackend: input.sandboxBackend ?? null,
      sandboxRunId: input.sandboxRunId ?? null,
      sandboxContainerName: input.sandboxContainerName ?? null,
    };
  }

  function resolveOpencodeConfigPath(scope, projectDir) {
    if (scope === "project") {
      if (!String(projectDir ?? "").trim()) {
        throw new Error("projectDir is required");
      }
      const chosen = mobileworkConfigPath(projectDir);
      return { chosenPath: chosen };
    }
    if (scope === "global") {
      const chosen = globalMobileworkConfigPath(globalOpencodeRoot());
      return { chosenPath: chosen };
    }
    throw new Error("scope must be 'project' or 'global'");
  }

  async function readOpencodeConfig(scope, projectDir) {
    const { chosenPath } = resolveOpencodeConfigPath(scope, projectDir);
    const exists = await pathExists(chosenPath);
    return {
      path: chosenPath,
      exists,
      content: exists ? await readFile(chosenPath, "utf8") : null,
    };
  }

  async function writeOpencodeConfig(scope, projectDir, content) {
    const { chosenPath } = resolveOpencodeConfigPath(scope, projectDir);
    await mkdir(path.dirname(chosenPath), { recursive: true });
    await writeFile(chosenPath, content, "utf8");
    return execResult(true, `Wrote ${chosenPath}`);
  }

  function resolveCommandsDir(scope, projectDir) {
    if (scope === "workspace") {
      if (!String(projectDir ?? "").trim()) {
        throw new Error("projectDir is required");
      }
      return path.join(mobileCoderProjectDir(projectDir), "commands");
    }
    if (scope === "global") {
      return path.join(globalOpencodeRoot(), "commands");
    }
    throw new Error("scope must be 'workspace' or 'global'");
  }

  async function listCommandNames(scope, projectDir) {
    const commandsDir = resolveCommandsDir(scope, projectDir);
    if (!(await isDirectory(commandsDir))) {
      return [];
    }
    const entries = await readdir(commandsDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name.replace(/\.md$/, ""))
      .sort();
  }

  async function writeCommandFile(scope, projectDir, command) {
    const safeName = sanitizeCommandName(command?.name);
    if (!safeName) {
      throw new Error("command.name is required");
    }
    const commandsDir = resolveCommandsDir(scope, projectDir);
    await mkdir(commandsDir, { recursive: true });
    const filePath = path.join(commandsDir, `${safeName}.md`);
    await writeFile(filePath, serializeCommandFrontmatter({ ...command, name: safeName }), "utf8");
    return execResult(true, `Wrote ${filePath}`);
  }

  async function deleteCommandFile(scope, projectDir, name) {
    const safeName = sanitizeCommandName(name);
    if (!safeName) {
      throw new Error("name is required");
    }
    const commandsDir = resolveCommandsDir(scope, projectDir);
    const filePath = path.join(commandsDir, `${safeName}.md`);
    if (await pathExists(filePath)) {
      await rm(filePath, { force: true });
    }
    return execResult(true, `Deleted ${filePath}`);
  }

  async function collectSkillRoots() {
    return [mobileworkSkillsDir()];
  }

  async function findSkillFile(projectDir, name) {
    const safeName = validateSkillName(name);
    for (const root of await collectSkillRoots()) {
      const direct = path.join(root, safeName, "SKILL.md");
      if (await pathExists(direct)) return direct;

      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(root, entry.name, safeName, "SKILL.md");
        if (await pathExists(nested)) return nested;
      }
    }
    return null;
  }

  async function ensureProjectSkillRoot(projectDir) {
    if (!String(projectDir ?? "").trim()) {
      throw new Error("projectDir is required");
    }
    const root = mobileworkSkillsDir();
    await mkdir(root, { recursive: true });
    return root;
  }

  // 仅暴露 main.mjs / ipc 簇真正使用的操作;其余 helper 保持闭包私有。
  // P2 Step2:登记表(selectedId 三别名 / reconcile / mutate)已退役,
  // readWorkspaceState 仅服务一次性迁移,不再导出。
  return {
    workspaceStatePath,
    migrateLegacyWorkspaceRegistryToServerIfNeeded,
    listLocalWorkspacePaths,
    readWorkspaceOpenworkConfig,
    writeWorkspaceOpenworkConfig,
    defaultWorkspaceOpenworkConfig,
    readOpencodeConfig,
    writeOpencodeConfig,
    listCommandNames,
    writeCommandFile,
    deleteCommandFile,
    validateSkillName,
    findSkillFile,
    ensureProjectSkillRoot,
  };
}
