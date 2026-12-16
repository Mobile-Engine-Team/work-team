import { expect, test, describe, beforeEach } from "bun:test";

import {
  formatDownloadBytes,
  selectAssetDownload,
  useAssetDownloadStore,
} from "./asset-download-store";

beforeEach(() => {
  useAssetDownloadStore.setState({ downloads: {} });
});

describe("asset-download-store —— 卡片级下载进度", () => {
  test("setDownload / patchDownload / clearDownload 全生命周期", () => {
    const store = useAssetDownloadStore.getState();
    store.setDownload("asset-1", { phase: "downloading", label: "正在下载安装包…", loaded: null, total: null });
    expect(selectAssetDownload(useAssetDownloadStore.getState().downloads, "asset-1")).toEqual({
      phase: "downloading",
      label: "正在下载安装包…",
      loaded: null,
      total: null,
    });

    store.patchDownload("asset-1", { loaded: 50, total: 100 });
    expect(selectAssetDownload(useAssetDownloadStore.getState().downloads, "asset-1")).toEqual({
      phase: "downloading",
      label: "正在下载安装包…",
      loaded: 50,
      total: 100,
    });

    store.clearDownload("asset-1");
    expect(selectAssetDownload(useAssetDownloadStore.getState().downloads, "asset-1")).toBeNull();
  });

  test("patchDownload 对不存在的条目是 no-op", () => {
    useAssetDownloadStore.getState().patchDownload("missing", { loaded: 1 });
    expect(useAssetDownloadStore.getState().downloads).toEqual({});
  });

  test("clearDownload 对不存在的条目保持引用不变（不触发多余渲染）", () => {
    const before = useAssetDownloadStore.getState().downloads;
    useAssetDownloadStore.getState().clearDownload("missing");
    expect(useAssetDownloadStore.getState().downloads).toBe(before);
  });

  test("selectAssetDownload 对空 id 返回 null", () => {
    expect(selectAssetDownload({}, null)).toBeNull();
    expect(selectAssetDownload({}, undefined)).toBeNull();
    expect(selectAssetDownload({}, "")).toBeNull();
  });

  test("formatDownloadBytes", () => {
    expect(formatDownloadBytes(512)).toBe("512 B");
    expect(formatDownloadBytes(2048)).toBe("2.0 KB");
    expect(formatDownloadBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
