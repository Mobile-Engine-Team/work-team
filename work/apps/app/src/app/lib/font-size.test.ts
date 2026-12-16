import { describe, expect, test } from "bun:test";

import {
  FONT_SIZE_BASE_PX,
  FONT_SIZE_DEFAULT_TIER,
  FONT_SIZE_STORAGE_KEY,
  FONT_SIZE_TIER_PX,
  FONT_SIZE_TIERS,
  applyFontSizeScale,
  fontSizeTierToScale,
  isFontSizeTier,
  persistFontSizeTier,
  readStoredFontSizeTier,
} from "./font-size";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe("字体大小档位契约", () => {
  test("档位顺序与滑块位置一致（小 / 默认 / 大）", () => {
    expect(FONT_SIZE_TIERS).toEqual(["small", "default", "large"]);
    expect(FONT_SIZE_TIER_PX).toEqual({ small: 12, default: 14, large: 18 });
    expect(FONT_SIZE_DEFAULT_TIER).toBe("default");
  });

  test("默认档不改动观感：缩放系数为 1", () => {
    expect(fontSizeTierToScale("default")).toBe(1);
    expect(FONT_SIZE_BASE_PX).toBe(14);
  });

  test("小 / 大按 14px 正文基准换算，且能精确还原承诺字号", () => {
    const small = fontSizeTierToScale("small");
    const large = fontSizeTierToScale("large");
    expect(small).toBe(12 / 14);
    expect(large).toBe(18 / 14);
    expect(small * FONT_SIZE_BASE_PX).toBe(12);
    expect(large * FONT_SIZE_BASE_PX).toBe(18);
  });

  test("只接受已知档位", () => {
    expect(isFontSizeTier("small")).toBe(true);
    expect(isFontSizeTier("default")).toBe(true);
    expect(isFontSizeTier("large")).toBe(true);
    expect(isFontSizeTier("huge")).toBe(false);
    expect(isFontSizeTier(null)).toBe(false);
    expect(isFontSizeTier(1)).toBe(false);
  });

  test("持久化与读回闭环；非法值回落 null", () => {
    const storage = memoryStorage();
    persistFontSizeTier(storage, "large");
    expect(storage.values.get(FONT_SIZE_STORAGE_KEY)).toBe("large");
    expect(readStoredFontSizeTier(storage)).toBe("large");
    expect(readStoredFontSizeTier(memoryStorage())).toBeNull();

    const corrupted = memoryStorage();
    corrupted.values.set(FONT_SIZE_STORAGE_KEY, "1.29");
    expect(readStoredFontSizeTier(corrupted)).toBeNull();

    const throwing = {
      getItem: () => {
        throw new Error("storage blocked");
      },
    };
    expect(readStoredFontSizeTier(throwing)).toBeNull();
  });

  test("应用只写字号 CSS 变量，不动页面缩放", () => {
    const written: Array<[string, string]> = [];
    const rootStyle = {
      setProperty: (property: string, value: string) => {
        written.push([property, value]);
      },
    };

    applyFontSizeScale(rootStyle, fontSizeTierToScale("small"));
    applyFontSizeScale(rootStyle, fontSizeTierToScale("large"));

    expect(written).toEqual([
      ["--mw-font-scale", String(12 / 14)],
      ["--mw-font-scale", String(18 / 14)],
    ]);
  });
});
