export type ExpertPackageZip = { filename: string; zipBytes: Uint8Array };

/**
 * 专家目录内容指纹（整目录 md5，口径与发布 zip 一致），注册成功后写入 registry。
 * @param kind 专家类型：installed | personal | preset
 * @param slug 专家 slug
 */
export async function getExpertContentMd5(kind: string, slug: string): Promise<string> {
  const b = getBridge();
  if (!b) {
    throw new Error("桌面端不可用");
  }
  const result = (await b.invoke("experts:contentMd5", { kind, slug })) as
    | { ok: true; contentMd5: string }
    | { ok: false; error?: string };
  if (!result || result.ok !== true || !result.contentMd5) {
    throw new Error((result as { error?: string })?.error || "专家目录指纹计算失败");
  }
  return result.contentMd5;
}

type Bridge = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
};

function getBridge(): Bridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { __MOBILEWORK__?: Bridge }).__MOBILEWORK__;
  return b && typeof b.invoke === "function" ? b : null;
}

/**
 * 导出专家/专家团目录为 zip（发布资产中心）：主进程按专家目录解析规则
 * 定位目录并打包，zipBase64 经 IPC 回传，渲染层不接触文件系统。
 * @param kind 专家类型：installed | personal | preset
 * @param slug 专家 slug
 */
export async function exportExpertPackageZip(
  kind: string,
  slug: string,
): Promise<ExpertPackageZip> {
  const b = getBridge();
  if (!b) {
    throw new Error("桌面端不可用");
  }
  try {
    const result = await b.invoke("experts:exportZip", { kind, slug });

    // 处理 IPC 返回结果
    if (result && typeof result === "object") {
      if ("ok" in result) {
        if (result.ok === true && "zipBase64" in result && "filename" in result) {
          const zipBytes = base64ToUint8Array((result as { zipBase64: string }).zipBase64);
          return { filename: (result as { filename: string }).filename, zipBytes };
        }
        if (result.ok === false && "error" in result) {
          throw new Error((result as { error: string }).error || "专家包导出失败");
        }
      }
    }

    // 如果结果不是预期格式，抛出详细错误
    console.error("[exportExpertPackageZip] 意外的 IPC 返回格式:", result);
    throw new Error("专家包导出失败：IPC 返回格式异常");
  } catch (error) {
    // 重新抛出已知错误
    if (error instanceof Error) {
      throw error;
    }
    // 处理对象形式的错误
    if (typeof error === "object" && error !== null) {
      const errObj = error as Record<string, unknown>;
      const message = errObj.diagnosticMessage || errObj.error || errObj.message || JSON.stringify(error);
      throw new Error(String(message));
    }
    throw new Error(String(error));
  }
}

/**
 * 上架成功后把资产 platform assetId 回写到「我的专家」条目：市场召唤同一专家时
 * 按 assetId 命中并复用本地源，避免下载安装成同 agentId 的第二条条目而冲突。
 * 失败只影响召唤复用路径，不阻塞上架，调用方应自行 catch。
 */
export async function bindExpertAssetId(slug: string, assetId: string): Promise<void> {
  const b = getBridge();
  if (!b) return;
  const result = (await b.invoke("experts:bindAssetId", { slug, assetId })) as
    | { ok: true }
    | { ok: false; error?: unknown };
  if (!result || result.ok !== true) {
    throw new Error("专家资产绑定失败");
  }
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
