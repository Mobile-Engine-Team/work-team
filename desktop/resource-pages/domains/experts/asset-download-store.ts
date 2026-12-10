import { create } from "zustand";

/**
 * 资产下载进度（专家/专家团/技能共用）——卡片/按钮级进度的唯一数据源。
 * 取代原全屏 AssetPackageProgressOverlay 的 running 态：下载进行中的状态按
 * 条目 id 挂在这里，由各卡片自己订阅渲染，不再遮挡整个页面。
 */
export type AssetDownloadPhase = "checking" | "downloading" | "installing" | "opening";

export type AssetDownloadState = {
  phase: AssetDownloadPhase;
  label: string;
  /** 已下载字节数；非下载阶段为 null。 */
  loaded: number | null;
  /** 响应 Content-Length；服务端不给（chunked）或非下载阶段为 null。 */
  total: number | null;
};

type AssetDownloadStore = {
  downloads: Record<string, AssetDownloadState>;
  setDownload: (id: string, state: AssetDownloadState) => void;
  patchDownload: (id: string, patch: Partial<AssetDownloadState>) => void;
  clearDownload: (id: string) => void;
};

export const useAssetDownloadStore = create<AssetDownloadStore>((set) => ({
  downloads: {},
  setDownload: (id, state) => set((current) => ({
    downloads: { ...current.downloads, [id]: state },
  })),
  patchDownload: (id, patch) => set((current) => {
    const existing = current.downloads[id];
    if (!existing) return current;
    return { downloads: { ...current.downloads, [id]: { ...existing, ...patch } } };
  }),
  clearDownload: (id) => set((current) => {
    if (!(id in current.downloads)) return current;
    const next = { ...current.downloads };
    delete next[id];
    return { downloads: next };
  }),
}));

/** 读取单条下载进度的选择器（无进度时返回 null）。 */
export function selectAssetDownload(
  downloads: Record<string, AssetDownloadState>,
  id: string | null | undefined,
): AssetDownloadState | null {
  if (!id) return null;
  return downloads[id] ?? null;
}

export function formatDownloadBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
