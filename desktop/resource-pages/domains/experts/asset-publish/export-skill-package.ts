import { desktopBridge } from "@/app/lib/desktop";

export type SkillPackageZip = { filename: string; zipBytes: Uint8Array<ArrayBuffer> };

/**
 * 导出已安装技能目录为 zip（发布资产中心）：主进程按 readLocalSkill 同一套解析
 * 规则定位技能目录并打包，zipBase64 经 IPC 回传，渲染层不接触文件系统。
 */
export async function exportSkillPackageZip(
  projectDir: string,
  skillId: string,
): Promise<SkillPackageZip> {
  const result = (await desktopBridge.exportSkillZipPackage(projectDir, skillId)) as
    | { ok: true; filename: string; zipBase64: string }
    | { ok: false; error?: string }
    | null
    | undefined;
  if (!result || result.ok !== true || !result.zipBase64) {
    const message =
      result && "error" in result && typeof result.error === "string" && result.error.trim()
        ? result.error.trim()
        : "技能包导出失败";
    throw new Error(message);
  }
  const binary = atob(result.zipBase64);
  const zipBytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) zipBytes[i] = binary.charCodeAt(i);
  return { filename: result.filename, zipBytes };
}

/** 技能目录内容指纹（整目录 md5，口径与发布 zip 一致），注册成功后写入 registry。 */
export async function getSkillContentMd5(projectDir: string, skillId: string): Promise<string> {
  const result = (await desktopBridge.skillContentMd5(projectDir, skillId)) as
    | { ok: true; contentMd5: string }
    | { ok: false; error?: string }
    | null
    | undefined;
  if (!result || result.ok !== true || !result.contentMd5) {
    const message =
      result && "error" in result && typeof result.error === "string" && result.error.trim()
        ? result.error.trim()
        : "技能内容指纹计算失败";
    throw new Error(message);
  }
  return result.contentMd5;
}
