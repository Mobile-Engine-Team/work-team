import { captureIdentityGuard, qualifyIdentityResult } from "@/app/lib/execution-identity";
import { assetPackageUserFacingMessage } from "../shared/assets-api";
import { assetPackageBridge } from "./asset-package-bridge";

/**
 * 资产无 latestVersion 时使用的安装身份版本。统一存储索引以版本为身份（空版本无法
 * 判定复用），用哨兵版本让无版本资产同样可复用安装结果；后续资产出现真实版本时
 * inspect 按 version-mismatch 自然重装，平滑过渡。
 * 注意：哨兵只作安装身份，绝不能传给资产下载 API（后端会按 version=0 拉包失败）。
 */
export const UNKNOWN_ASSET_PACKAGE_VERSION = "0";

export type AssetPackageInstallPhase = "downloading" | "installing";

export type AssetPackageProgress = {
  phase: AssetPackageInstallPhase;
  label: string;
  /** 下载阶段的字节进度：loaded 累计字节数；total 为 Content-Length（未知时 null）。 */
  loaded?: number | null;
  total?: number | null;
};

/**
 * 下载资产安装包 zip，并安装专家/专家团到统一存储（~/.mobilework/experts/installed）。
 * 下载阶段失败统一抛出可供 UI 映射的错误（见 assetPackageUserFacingMessage）。
 * `options.assetName` 仅作 slug 兜底（包内 expert.json 无 slug 的老包）。
 */
export async function installExpertOrTeamFromAssetPackage(
  assetId: string,
  workspaceRoot: string,
  packageVersion: string,
  onProgress?: (progress: AssetPackageProgress) => void,
  options?: { assetName?: string },
): Promise<{ primaryAgentId?: string }> {
  const assertCurrent = captureIdentityGuard();
  let zipBytes: Uint8Array;
  const version = packageVersion.trim();
  try {
    // 哨兵版本只作安装身份，下载时按「无版本」处理（拉最新包）。
    const downloadVersion = version && version !== UNKNOWN_ASSET_PACKAGE_VERSION ? version : "";
    const pkg = await qualifyIdentityResult(assetPackageBridge.downloadAssetInstallPackage(
      assetId,
      downloadVersion || onProgress
        ? {
            ...(downloadVersion ? { version: downloadVersion } : {}),
            ...(onProgress
              ? {
                  onBytes: (loaded: number, total: number | null) =>
                    onProgress({ phase: "downloading", label: "正在下载安装包…", loaded, total }),
                }
              : {}),
          }
        : undefined,
    ), assertCurrent);
    zipBytes = pkg.zipBytes;
  } catch (error) {
      assertCurrent();
    throw new Error(assetPackageUserFacingMessage(error));
  }
  if (!zipBytes?.byteLength) {
    throw new Error(assetPackageUserFacingMessage(new Error("安装包为空")));
  }

  onProgress?.({ phase: "installing", label: "正在安装…" });
  const result = await qualifyIdentityResult(assetPackageBridge.engineInstallPresetZipPackage(workspaceRoot, zipBytes, {
    overwrite: true,
    ...(options?.assetName?.trim() ? { assetName: options.assetName.trim() } : {}),
    ...(version ? { assetId, packageVersion: version } : {}),
  }), assertCurrent);
  if (!result.ok) {
    throw new Error(result.error?.trim() || "安装失败");
  }
  return {
    ...(result.primaryAgentId ? { primaryAgentId: result.primaryAgentId } : {}),
  };
}

/**
 * 下载资产安装包 zip，并安装技能到本机共享技能目录。
 * `options.version` 用于 install-package 的版本参数与主进程下载缓存键；应传详情接口
 * installPackage.packageVersion（后端存储版本），列表 latestVersion 格式可能匹配不到。
 * `options.overwrite` 仅内置技能动态更新使用（PRD §6.4：云更新 overwrite:true 覆盖
 * 共享目录同名技能）；市场安装保持默认 false（不得覆盖用户已有技能）。
 * `options.marketMarker` 由调用方显式声明「按市场副本安装」（目标目录 id 与用户上架技能
 * 同键）：引擎改写包内 SKILL.md name 为 `name-<hash8>` 并落到后缀目录，原目录不触碰。
 * 不能依赖引擎报冲突来触发——上架后从市场装回内容一致时引擎判幂等 skip，冲突不会出现。
 */
export async function installSkillFromAssetPackageWithProgress(
  assetId: string,
  workspaceRoot: string,
  skill: { id: string },
  onProgress?: (progress: AssetPackageProgress) => void,
  options?: {
    version?: string;
    overwrite?: boolean;
    marketMarker?: string;
  },
): Promise<string> {
  const assertCurrent = captureIdentityGuard();
  onProgress?.({ phase: "downloading", label: "正在下载安装包…" });
  let zipBytes: Uint8Array;
  const version = options?.version?.trim();
  try {
    const pkg = await qualifyIdentityResult(assetPackageBridge.downloadAssetInstallPackage(
      assetId,
      version || onProgress
        ? {
            ...(version ? { version } : {}),
            ...(onProgress
              ? {
                  onBytes: (loaded: number, total: number | null) =>
                    onProgress({ phase: "downloading", label: "正在下载安装包…", loaded, total }),
                }
              : {}),
          }
        : undefined,
    ), assertCurrent);
    zipBytes = pkg.zipBytes;
    console.log(
      `[preset-install] 技能下载完成 asset=${assetId} packageVersion=${pkg.packageVersion} zipBytes=${zipBytes?.byteLength ?? 0}`,
    );
  } catch (error) {
      assertCurrent();
    console.warn(`[preset-install] 技能下载失败 asset=${assetId} version=${version ?? "-"}`, error);
    throw new Error(assetPackageUserFacingMessage(error));
  }
  if (!zipBytes?.byteLength) {
    throw new Error(assetPackageUserFacingMessage(new Error("安装包为空")));
  }
  if (zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
    throw new Error("安装包不是有效的 zip 文件");
  }

  onProgress?.({ phase: "installing", label: "正在安装…" });
  // 资产目录 id 不是包内技能 id；后者必须由已校验的 SKILL.md 推导。无 marker 时行为与
  // 现状一致（无冲突安装/幂等 skip，冲突返回 skill_already_exists）。
  const result = await qualifyIdentityResult(assetPackageBridge.engineInstallSkillZipPackage(workspaceRoot, zipBytes, {
    overwrite: options?.overwrite === true,
    ...(options?.marketMarker ? { marketMarker: options.marketMarker } : {}),
  }), assertCurrent);
  if (!result.ok) {
    throw new Error(result.error || "技能安装失败");
  }
  return result.id ?? skill.id;
}
