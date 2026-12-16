import { useEffect, useState } from "react";

import { appBuildInfo, type AppBuildInfo } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/utils";
import { PRODUCT_VERSION } from "./brand";

/** 与设置「软件配置」客户端版本同一取值：桌面 productVersion，否则构建注入的 PRODUCT_VERSION。 */
export function clientProductVersion(build: Pick<AppBuildInfo, "productVersion"> | null | undefined): string {
  const version = build?.productVersion?.trim();
  if (version) return version;
  return PRODUCT_VERSION;
}

function isAppBuildInfo(value: unknown): value is AppBuildInfo {
  return typeof value === "object" && value !== null && "version" in value && typeof value.version === "string";
}

export function useClientProductVersion(): string {
  const desktop = isDesktopRuntime();
  const [build, setBuild] = useState<AppBuildInfo | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void appBuildInfo()
      .then((info) => {
        if (alive) setBuild(isAppBuildInfo(info) ? info : null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [desktop]);

  return clientProductVersion(build);
}
