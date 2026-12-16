import { useEffect, useMemo, useState } from "react";

import { listExpertCatalog } from "@/react-app/domains/auth/mobilework-client";
import { expertCatalogIdentityKeys } from "./expert-catalog-view";
import type { RecentExpertAvailability } from "./expert-handoff";

/**
 * 「最近召唤」的可用性台账 —— 本地已安装集合（IPC 本地索引，不依赖网络）。
 *
 * 与 `RecentExpertAvailability.catalog`（在架目录，调用方已经有这份数据，作为参数传入）一起
 * 交给 `filterAvailableRecentExperts` 判定。为什么分成两半：
 * - **已安装**必须来自本地（`experts:catalogList` 读统一存储索引），离线也能判定；
 * - **在架**只有调用方手里的目录数据知道（避免再发一次请求、也避免两份数据源漂移）。
 *
 * 读不到（桌面桥不可用 / 索引读取失败）时返回 `undefined` —— 过滤会 fail-open 保留，
 * 绝不让「最近召唤」在弱网或异常下整体消失。
 */
export function useRecentExpertsAvailability(
  catalogKeys: ReadonlySet<string> | undefined,
): RecentExpertAvailability {
  const [installedKeys, setInstalledKeys] = useState<ReadonlySet<string> | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void listExpertCatalog()
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setInstalledKeys(undefined);
          return;
        }
        setInstalledKeys(new Set(result.entries.flatMap(expertCatalogIdentityKeys)));
      })
      .catch(() => {
        if (!cancelled) setInstalledKeys(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return useMemo(
    () => ({ installed: installedKeys ?? undefined, catalog: catalogKeys }),
    [catalogKeys, installedKeys],
  );
}
