import { getDesktopPathRoots } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";

/** Tests inject the bridge; production always consumes desktop path authority. */
export type ScratchFolderPathDeps = {
  isDesktop?: () => boolean;
  getRoots?: typeof getDesktopPathRoots;
};

/** Default workspace path SSOT: settings override, then desktop prod/UAT identity.
 * Used only when no registered default exists; never derive a second home in callers.
 */
export async function resolveScratchFolderPath(
  scratchPref: string | null,
  deps: ScratchFolderPathDeps = {},
): Promise<string | null> {
  const override = scratchPref?.trim();
  if (override) return override;
  const isDesktop = deps.isDesktop ?? isDesktopRuntime;
  if (!isDesktop()) return null;
  const getRoots = deps.getRoots ?? getDesktopPathRoots;
  try {
    const roots = await getRoots();
    if (roots.defaultWorkspaceDir?.trim()) return roots.defaultWorkspaceDir;
    // 未登录或旧桥未给出账号目录时不再拼共享父目录。
    return null;
  } catch {
    return null;
  }
}
