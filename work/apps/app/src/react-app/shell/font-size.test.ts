import { describe, expect, test } from "bun:test";

import { FONT_SIZE_STORAGE_KEY } from "../../app/lib/font-size";
import { applyFontSizePreference, bootstrapFontSizePreference } from "./font-size";

function createStorageSpy(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    values,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    },
  };
}

function createRootStyleSpy() {
  const properties = new Map<string, string>();
  return {
    properties,
    style: {
      setProperty: (property: string, value: string) => {
        properties.set(property, value);
      },
    },
  };
}

describe("字体大小偏好应用入口", () => {
  test("选择档位：持久化档位并只写字号 CSS 变量", () => {
    const { values, storage } = createStorageSpy();
    const root = createRootStyleSpy();

    applyFontSizePreference("large", { storage, rootStyle: root.style });

    expect(values.get(FONT_SIZE_STORAGE_KEY)).toBe("large");
    expect(Array.from(root.properties.keys())).toEqual(["--mw-font-scale"]);
    expect(root.properties.get("--mw-font-scale")).toBe(String(18 / 14));
  });

  test("启动读回：应用已存档位", () => {
    const { storage } = createStorageSpy({ [FONT_SIZE_STORAGE_KEY]: "small" });
    const root = createRootStyleSpy();

    const tier = bootstrapFontSizePreference(storage, root.style);

    expect(tier).toBe("small");
    expect(root.properties.get("--mw-font-scale")).toBe(String(12 / 14));
  });

  test("启动读回：无存储或非法存储回到默认档（系数 1）", () => {
    const empty = createStorageSpy();
    const corrupted = createStorageSpy({ [FONT_SIZE_STORAGE_KEY]: "1.29" });

    for (const { storage } of [empty, corrupted]) {
      const root = createRootStyleSpy();
      expect(bootstrapFontSizePreference(storage, root.style)).toBe("default");
      expect(root.properties.get("--mw-font-scale")).toBe("1");
    }
  });

  test("没有 DOM 时安全降级（不抛错）", () => {
    expect(() => applyFontSizePreference("large", { storage: null, rootStyle: null })).not.toThrow();
    expect(bootstrapFontSizePreference(null, null)).toBe("default");
  });
});
