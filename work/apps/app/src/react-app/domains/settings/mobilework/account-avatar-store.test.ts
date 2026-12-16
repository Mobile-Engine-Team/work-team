import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { useAccountAvatarStore } from "./account-avatar-store";
import { readAccountAvatar, writeAccountAvatar } from "./lib/account-storage";

const AVATAR = "data:image/png;base64,AAAA";
const OTHER_AVATAR = "data:image/png;base64,BBBB";
const keyOf = (accountId: string) => `mobilework.account.avatar.${accountId}`;

class FakeStorage {
  private data = new Map<string, string>();
  failWrites = false;

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

let storage: FakeStorage;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

beforeEach(() => {
  storage = new FakeStorage();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
  useAccountAvatarStore.setState({ avatars: {} });
});

afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

describe("头像的本机存取", () => {
  test("按账号分开存，互不干扰", () => {
    expect(writeAccountAvatar("account-a", AVATAR)).toBe(true);
    expect(readAccountAvatar("account-a")).toBe(AVATAR);
    expect(readAccountAvatar("account-b")).toBeNull();
    expect(readAccountAvatar("")).toBeNull();
  });

  test("本机存不进（配额满/隐私模式）时返回 false，不假装成功", () => {
    storage.failWrites = true;
    expect(writeAccountAvatar("account-a", AVATAR)).toBe(false);
    expect(readAccountAvatar("account-a")).toBeNull();
  });

  test("存的内容不像图片数据地址时按没有处理", () => {
    storage.setItem(keyOf("account-a"), JSON.stringify("https://example.com/me.png"));
    expect(readAccountAvatar("account-a")).toBeNull();
  });
});

describe("头像广播", () => {
  test("保存成功：写入本机并广播给消费方", () => {
    expect(useAccountAvatarStore.getState().save("account-a", AVATAR)).toBe(true);
    expect(useAccountAvatarStore.getState().avatars["account-a"]).toBe(AVATAR);
    expect(readAccountAvatar("account-a")).toBe(AVATAR);
  });

  test("保存失败：返回 false 且不改动已广播的头像", () => {
    useAccountAvatarStore.getState().save("account-a", AVATAR);
    storage.failWrites = true;
    expect(useAccountAvatarStore.getState().save("account-a", OTHER_AVATAR)).toBe(false);
    expect(useAccountAvatarStore.getState().avatars["account-a"]).toBe(AVATAR);
    expect(readAccountAvatar("account-a")).toBe(AVATAR);
  });

  test("每个账号只从本机读一次，之后以广播的值为准", () => {
    storage.setItem(keyOf("account-a"), JSON.stringify(AVATAR));
    useAccountAvatarStore.getState().load("account-a");
    expect(useAccountAvatarStore.getState().avatars["account-a"]).toBe(AVATAR);

    storage.setItem(keyOf("account-a"), JSON.stringify(OTHER_AVATAR));
    useAccountAvatarStore.getState().load("account-a");
    expect(useAccountAvatarStore.getState().avatars["account-a"]).toBe(AVATAR);
  });
});
