/** @jsxImportSource react */
/**
 * 统一专家存储 catalog 的轻量 hook：组件挂载时拉取 `listExpertCatalog()`，
 * 失败静默降级为空列表（Composer 浮层退回只显示 MRU）。卸载成功后调用方
 * 用 refresh() 重新拉取。Composer 与专家工作区共用。
 */

import { useCallback, useEffect, useState } from "react";

import { listExpertCatalog, type ExpertCatalogEntryView } from "../auth/mobilework-client";

export type ExpertCatalogState = {
  entries: ExpertCatalogEntryView[];
  /** 首次拉取已结算（成功或失败）。 */
  loaded: boolean;
  refresh: () => Promise<void>;
};

export function useExpertCatalog(): ExpertCatalogState {
  const [entries, setEntries] = useState<ExpertCatalogEntryView[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const result = await listExpertCatalog();
      if (result.ok) {
        setEntries(result.entries);
      } else {
        setEntries([]);
      }
    } catch {
      // catalog 读取失败不阻塞 UI：调用方按空列表降级（如只显示最近召唤）。
      setEntries([]);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { entries, loaded, refresh };
}
