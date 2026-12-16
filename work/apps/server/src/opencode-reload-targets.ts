/**
 * Which OpenCode instances a workspace-level reload must dispose.
 *
 * Why this exists: opencode buckets instances by **directory**, and the default
 * (scratch) workspace runs each session in its own subdirectory
 * (`<root>/<dirId>/`, see session-subdir-map.ts). A reload that only disposes
 * the workspace root therefore leaves every live session instance running on
 * stale config — which is exactly what happens after installing an expert from
 * the asset center: the expert is projected into `<root>/.mobile-coder/`, the root
 * instance re-reads it, and the session the user is sitting in does not.
 *
 * Reload intent is "re-read config", so a directory with no live instance needs
 * no dispose: its first real request boots fresh and reads the latest config.
 * That is what `isTouched` filters on — see opencode-touched-directories.ts for
 * why disposing an untouched directory is actively harmful (it BOOTS the
 * instance just to tear it down, 60-120s+ on a cold engine).
 *
 * Non-default workspaces pass an empty `sessionSubdirectories` and keep exactly
 * their previous single-target behaviour.
 *
 * This is also what lets the asset-center install verify against the workspace
 * root alone: covering every live directory here makes instance freshness a
 * structural property, so the caller only has to check that the projection
 * itself is valid (see reloadAndVerifyAssetPrimaryAgent in
 * apps/app/src/react-app/domains/experts/tabs-experts.tsx).
 */
import { engineDirectoryKey } from "./on-disk-directory.js";

export type OpencodeReloadTargets = {
  /** Directories with a live instance, root first. Dispose each. */
  targets: string[];
  /** Candidates with no live instance — nothing to dispose. Logged, not an error. */
  skipped: string[];
};

/**
 * Split the reload candidates (workspace root + its per-session subdirectories)
 * into "has a live instance, must dispose" and "cold, skip".
 *
 * The root stays first so the most important instance is disposed even if a
 * later subdir dispose fails. Duplicates are collapsed by directory identity
 * (`engineDirectoryKey`): the same physical directory can arrive with a
 * different spelling (Windows extended-length vs drive path, case variants from
 * the desktop registry), and disposing it twice would double the cost.
 */
export function resolveOpencodeReloadTargets(input: {
  rootDirectory: string;
  sessionSubdirectories: readonly string[];
  isTouched: (directory: string) => boolean;
}): OpencodeReloadTargets {
  const targets: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();

  for (const candidate of [input.rootDirectory, ...input.sessionSubdirectories]) {
    const trimmed = candidate?.trim() ?? "";
    if (!trimmed) continue;
    // 去重键用**目录身份**（大小写/尾分隔符/Windows 前缀都归一到同一键），值与 isTouched
    // 的口径一致；用传输拼写当键时，同一物理目录的大小写变体会被当成两个目标各释放一次。
    const key = engineDirectoryKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    if (input.isTouched(trimmed)) targets.push(trimmed);
    else skipped.push(trimmed);
  }

  return { targets, skipped };
}
