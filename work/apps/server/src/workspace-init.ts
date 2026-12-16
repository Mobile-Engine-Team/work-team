import { basename, dirname } from "node:path";
import { readFile, writeFile } from "node:fs/promises";

import { ensureDir, exists } from "./utils.js";
import { ApiError } from "./errors.js";
import { mobileCoderProjectDir, mobileworkConfigPath, mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";
import { ensureOpencodePluginSeed } from "@openwork/mobilework-paths/opencode-seed";
import { openworkConfigPath } from "./workspace-files.js";
import { readJsoncFile } from "./jsonc.js";
import type { ReloadReason } from "./types.js";

type WorkspaceOpenworkConfig = {
  version: number;
  workspace?: {
    name?: string | null;
    createdAt?: number | null;
    preset?: string | null;
  } | null;
  authorizedRoots: string[];
  reload?: {
    auto?: boolean;
    resume?: boolean;
  } | null;
};

type EnsureWorkspaceFilesResult = {
  changed: boolean;
  reloadReasons: ReloadReason[];
};

function normalizePreset(preset: string | null | undefined): string {
  const trimmed = preset?.trim() ?? "";
  if (!trimmed) return "starter";
  return trimmed;
}

async function ensureWorkspaceOpenworkConfig(workspaceRoot: string, preset: string): Promise<boolean> {
  const path = openworkConfigPath(workspaceRoot);
  if (await exists(path)) return false;
  const now = Date.now();
  const config: WorkspaceOpenworkConfig = {
    version: 1,
    workspace: {
      name: basename(workspaceRoot) || "Workspace",
      createdAt: now,
      preset,
    },
    authorizedRoots: [workspaceRoot],
    reload: null,
  };
  await ensureDir(dirname(path));
  await writeFile(path, JSON.stringify(config, null, 2) + "\n", "utf8");
  return true;
}

async function ensureOpencodeConfig(workspaceRoot: string): Promise<boolean> {
  const path = mobileworkConfigPath(workspaceRoot);
  if (await exists(path)) {
    await readJsoncFile<Record<string, unknown>>(path, {}, { allowInvalid: true });
  }
  return false;
}

/**
 * 工作区标记文件（`.mobilework-workspace`，「这是 MobileWork 工作区根」的唯一磁盘事实，
 * 见 @openwork/mobilework-paths 的 MOBILEWORK_WORKSPACE_MARKER_FILE）。孤儿子工作空间
 * 判定与会话子目录扫描都以它为界——不能用裸 `.opencode` 存在性（专家工作流会往会话
 * 产物目录写 `.opencode/scripts`，2026-09-22 会话消失事故）。幂等：已存在则不动。
 */
async function ensureWorkspaceMarker(workspaceRoot: string): Promise<boolean> {
  const path = mobileworkWorkspaceMarkerPath(workspaceRoot);
  if (await exists(path)) return false;
  await writeFile(path, JSON.stringify({ version: 1, createdAt: Date.now() }, null, 2) + "\n", "utf8");
  return true;
}

export async function ensureWorkspaceFiles(workspaceRoot: string, presetInput: string): Promise<EnsureWorkspaceFilesResult> {
  const preset = normalizePreset(presetInput);
  if (!workspaceRoot.trim()) {
    throw new ApiError(400, "invalid_workspace_path", "workspace path is required");
  }
  await ensureDir(workspaceRoot);
  const reloadReasons = new Set<ReloadReason>();
  await ensureWorkspaceMarker(workspaceRoot);
  if (await ensureOpencodeConfig(workspaceRoot)) reloadReasons.add("config");
  // 与桌面运行时共用离线预置：mobile-coder 自行写入原生插件 shim，已存在的 zod
  // 使其跳过联网安装。只复制当前引擎使用的完整 zod，不再携带旧引擎兼容依赖，
  // 不把复制或安装推迟到首次执行，也不改变登记事务边界。
  // 失败仍按原策略告警并交给引擎处理，不伪造离线依赖已经就绪。
  try {
    const seed = await ensureOpencodePluginSeed({ dir: mobileCoderProjectDir(workspaceRoot) });
    if (!seed.ok) console.warn(`[workspace-init] ${seed.diagnostic}`);
  } catch (error) {
    console.warn(`[workspace-init] opencode install hardening failed for ${workspaceRoot}:`, error);
  }
  const openworkConfigChanged = await ensureWorkspaceOpenworkConfig(workspaceRoot, preset);
  return {
    changed: openworkConfigChanged || reloadReasons.size > 0,
    reloadReasons: Array.from(reloadReasons),
  };
}

/**
 * 启动期批量初始化:单个工作区不可达(盘符掉线/网络映射未恢复/目录被删)不能拖垮
 * 整个 server 启动——否则登记表里任何一个失效工作区都会让引擎永远起不来(见
 * docs/fix-records/2026-08-12-engine-boot-workspace-unreachable.md)。失败降级为
 * 告警并继续,其余工作区照常可用;当前选中的启动工作区在更上游(desktop
 * engineStart 的 mkdir)已先行把关,这里兜底的是登记表里的其余工作区。
 */
export async function ensureWorkspaceFilesBestEffort(
  workspaces: ReadonlyArray<{ path: string; preset?: string | null }>,
): Promise<void> {
  for (const workspace of workspaces) {
    try {
      await ensureWorkspaceFiles(workspace.path, workspace.preset ?? "starter");
    } catch (error) {
      console.warn(
        `[workspace-init] skipping unreachable workspace ${workspace.path}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

export async function readRawOpencodeConfig(path: string): Promise<{ exists: boolean; content: string | null }> {
  const hasFile = await exists(path);
  if (!hasFile) {
    return { exists: false, content: null };
  }
  const content = await readFile(path, "utf8");
  return { exists: true, content };
}
