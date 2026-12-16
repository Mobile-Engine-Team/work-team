import { useEffect, useState } from "react";

import {
  fetchAuthorizedAssetObjectUrl,
  needsAuthorizedAssetFetch,
} from "./assets-api";

/**
 * 需鉴权的资产图（专家、技能与连接器图标）：
 * `<img>` 无法带 Authorization，鉴权拉取后用 blob URL；本地静态资源仍直接用原始 URL。
 */
export function useAssetImageSrc(imageUrl: string | undefined): {
  src: string | undefined;
  broken: boolean;
  markBroken: () => void;
} {
  const [src, setSrc] = useState<string | undefined>();
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
    const url = imageUrl?.trim();
    if (!url) {
      setSrc(undefined);
      return;
    }

    if (!needsAuthorizedAssetFetch(url)) {
      setSrc(url);
      return;
    }

    let cancelled = false;
    let objectUrl: string | undefined;
    setSrc(undefined);

    void fetchAuthorizedAssetObjectUrl(url)
      .then((next) => {
        if (cancelled) {
          URL.revokeObjectURL(next);
          return;
        }
        objectUrl = next;
        setSrc(next);
      })
      .catch(() => {
        if (!cancelled) {
          setSrc(undefined);
          setBroken(true);
        }
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageUrl]);

  return {
    src,
    broken,
    markBroken: () => setBroken(true),
  };
}
