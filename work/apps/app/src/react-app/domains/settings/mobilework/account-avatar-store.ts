import { useEffect } from "react";
import { create } from "zustand";

import { readAccountAvatar, writeAccountAvatar } from "./lib/account-storage";

/**
 * 本人头像的读写与广播。
 *
 * 头像只存在本机（用户 2026-10-12 拍板），账户卡与侧栏两处都要跟着变：渲染层各挂各的，
 * 所以读写收在这个小 store 里，谁改了谁调 save，两个消费方都从 useAccountAvatar 取。
 */
type AccountAvatarStore = {
  /** accountId → 头像数据地址；null 表示这个账号没有自定义头像。 */
  avatars: Record<string, string | null>;
  /** 从本机读一次（每个账号只读一次，之后由 save 维护）。 */
  load: (accountId: string) => void;
  /** 存并广播；本机存储写不进时返回 false，界面须提示失败。 */
  save: (accountId: string, dataUrl: string) => boolean;
};

export const useAccountAvatarStore = create<AccountAvatarStore>((set, get) => ({
  avatars: {},
  load: (accountId) => {
    if (accountId in get().avatars) return;
    set((state) => ({
      avatars: { ...state.avatars, [accountId]: readAccountAvatar(accountId) },
    }));
  },
  save: (accountId, dataUrl) => {
    if (!writeAccountAvatar(accountId, dataUrl)) return false;
    set((state) => ({ avatars: { ...state.avatars, [accountId]: dataUrl } }));
    return true;
  },
}));

/** 当前账号的自定义头像，没有则为 null（界面回退到首字圆签）。 */
export function useAccountAvatar(accountId: string | null | undefined): string | null {
  const url = useAccountAvatarStore((state) => (accountId ? state.avatars[accountId] : null) ?? null);
  const load = useAccountAvatarStore((state) => state.load);
  useEffect(() => {
    if (accountId) load(accountId);
  }, [accountId, load]);
  return url;
}
