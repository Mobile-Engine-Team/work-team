import { installSkillFromAssetPackageWithProgress, type AssetPackageProgress } from "./install-from-asset-package";
import type { SkillInstallEntry } from "../shared/sync-workspace-skills";

/**
 * 技能市场安装：下载 install-package 返回的 zip，解压后安装到本机共享技能目录。
 */
export async function installSkillFromAssetPackage(
  assetId: string,
  workspaceRoot: string,
  skill: SkillInstallEntry,
  onProgress?: (progress: AssetPackageProgress) => void,
  options?: {
    version?: string;
    /** 目标目录 id 与用户上架技能同键时显式声明按市场副本安装（引擎落到 `id-<hash8>` 后缀目录）。 */
    marketMarker?: string;
  },
): Promise<string> {
  return installSkillFromAssetPackageWithProgress(assetId, workspaceRoot, skill, onProgress, options);
}
