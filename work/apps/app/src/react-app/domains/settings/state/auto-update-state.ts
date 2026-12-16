/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";

import type { UpdateViewState } from "@/app/lib/desktop";

// 更新协调器（electron/update/coordinator.mjs）的 renderer 状态订阅。
// 数据经 preload 的 autoUpdate 桥接：getState / onState 拉取+订阅视图状态，
// reveal 打开安装包所在文件夹（macOS/Linux）、launchInstaller 登记「退出后启动
// 安装包」（Windows）—— 二者都由 shell/update-prompt-layer.tsx 在交接成功后退出
// 客户端。发起检查走 shell/auto-update-check.ts 共享控制器（「我的」下拉框入口）。
// 全部逻辑只依赖桥接，web 模式桥接缺失时静默降级为 null。

type AutoUpdateBridge = NonNullable<Window["__MOBILEWORK_ELECTRON__"]>["autoUpdate"];

function autoUpdateBridge(): AutoUpdateBridge | null {
  if (typeof window === "undefined") return null;
  return window.__MOBILEWORK_ELECTRON__?.autoUpdate ?? null;
}

export function useAutoUpdateState() {
  const [view, setView] = useState<UpdateViewState | null>(null);

  useEffect(() => {
    const bridge = autoUpdateBridge();
    if (!bridge?.getState) return;
    let cancelled = false;
    void bridge
      .getState()
      .then((next) => {
        if (!cancelled && next) setView(next);
      })
      .catch((error) => {
        // 初始拉取失败不阻塞订阅（onState 会继续推状态），但不能无声吞掉。
        console.warn("[auto-update] initial getState failed:", error);
      });
    const unsubscribe = bridge.onState?.((next) => setView(next));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const revealPackage = useCallback(async (): Promise<boolean> => {
    const bridge = autoUpdateBridge();
    if (!bridge?.reveal) return false;
    try {
      const result = await bridge.reveal();
      return result?.ok === true;
    } catch (error) {
      // 打开文件管理器失败只落日志：主进程已记 detail，失败提示由调用方统一给出。
      console.warn("[auto-update] reveal failed:", error);
      return false;
    }
  }, []);

  /** Windows「重启更新」：登记「退出后启动安装包」，成功即退出客户端（由调用方执行）。 */
  const launchInstaller = useCallback(async (): Promise<boolean> => {
    const bridge = autoUpdateBridge();
    if (!bridge?.launchInstaller) return false;
    try {
      const result = await bridge.launchInstaller();
      return result?.ok === true;
    } catch (error) {
      // 登记失败只落日志：主进程已记 detail，失败提示由调用方统一给出。
      console.warn("[auto-update] launch installer failed:", error);
      return false;
    }
  }, []);

  return {
    view,
    revealPackage,
    launchInstaller,
  };
}
