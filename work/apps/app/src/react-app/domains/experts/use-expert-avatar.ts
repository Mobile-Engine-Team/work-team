import { useEffect, useState } from "react";
import { expertsReadAvatar } from "../auth/mobilework-client";
import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import { catalogEntryToPendingExpert } from "./expert-catalog-view";
import type { PendingExpert } from "./expert-handoff";

const expertAvatarCache = new Map<string, string>();

/**
 * 按 kind+slug 读取专家包头像（catalog 索引不带头像，浮层/召唤按需取）。
 * 带会话级缓存；失败或没有头像一律返回空串，永不抛。
 */
export async function loadExpertAvatar(kind: string, slug: string): Promise<string> {
  const key = `${kind}:${slug}`;
  const cached = expertAvatarCache.get(key);
  if (cached !== undefined) return cached;
  const avatarSrc = await expertsReadAvatar({ kind, slug })
    .then((result) => (result.ok ? result.avatarSrc : ""))
    .catch(() => "");
  expertAvatarCache.set(key, avatarSrc);
  return avatarSrc;
}

/** 从 catalog 条目取头像的便捷入口（条目已带 kind/slug）。 */
export function loadCatalogEntryAvatar(entry: { kind: string; slug: string }): Promise<string> {
  return loadExpertAvatar(entry.kind, entry.slug);
}

/** catalog 条目 → 带真实头像的 PendingExpert（浮层召唤与「我的专家」共用）。 */
export async function catalogEntryToPendingExpertWithAvatar(
  entry: ExpertCatalogEntryView,
): Promise<PendingExpert> {
  let avatarSrc = "";
  try {
    avatarSrc = await loadCatalogEntryAvatar(entry);
  } catch {
    // 取头像失败不算召唤失败，照常返回不带头像的 pending（回退默认图标）。
    avatarSrc = "";
  }
  const pending = catalogEntryToPendingExpert(entry);
  return avatarSrc ? { ...pending, avatarSrc } : pending;
}

/** 浮层「个人专家」行：按 kind+slug 取头像；缺参不请求。 */
export function useExpertAvatarSrc(kind: string | undefined, slug: string | undefined): string | undefined {
  const key = kind && slug ? `${kind}:${slug}` : "";
  const [src, setSrc] = useState<string | undefined>(() => (key ? expertAvatarCache.get(key) : undefined));
  useEffect(() => {
    if (!kind || !slug) {
      setSrc(undefined);
      return;
    }
    let cancelled = false;
    void loadExpertAvatar(kind, slug).then((value) => {
      if (!cancelled) setSrc(value);
    });
    return () => {
      cancelled = true;
    };
  }, [key, kind, slug]);
  return src;
}
