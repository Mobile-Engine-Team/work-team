import { describe, expect, test } from "bun:test";

import {
  FONT_ZOOM_MAX,
  FONT_ZOOM_MIN,
  FONT_ZOOM_STORAGE_KEY,
  applyFontZoom,
  normalizeFontZoom,
  parseFontZoomShortcut,
  persistFontZoom,
  readStoredFontZoom,
} from "./font-zoom";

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

function shortcut(overrides: Partial<Parameters<typeof parseFontZoomShortcut>[0]>) {
  return parseFontZoomShortcut({
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...overrides,
  });
}

describe("整页缩放快捷键", () => {
  test("存储键与服务端无关的第二版（字号档位不再写入）", () => {
    expect(FONT_ZOOM_STORAGE_KEY).toBe("openwork.desktop-font-zoom.v2");
  });

  test("识别 Cmd/Ctrl 加号、减号与 0", () => {
    expect(shortcut({ code: "Equal", key: "=", metaKey: true })).toBe("in");
    expect(shortcut({ code: "NumpadAdd", key: "+", ctrlKey: true })).toBe("in");
    expect(shortcut({ code: "Minus", key: "-", metaKey: true })).toBe("out");
    expect(shortcut({ code: "NumpadSubtract", key: "-", ctrlKey: true })).toBe("out");
    expect(shortcut({ code: "Digit0", key: "0", metaKey: true })).toBe("reset");
    expect(shortcut({ code: "Equal", key: "=" })).toBeNull();
    expect(shortcut({ code: "Equal", key: "=", metaKey: true, altKey: true })).toBeNull();
    expect(shortcut({ key: "a", code: "KeyA", metaKey: true })).toBeNull();
  });

  test("归一化保持既有钳制与两位取整语义", () => {
    expect(normalizeFontZoom(FONT_ZOOM_MIN - 0.1)).toBe(FONT_ZOOM_MIN);
    expect(normalizeFontZoom(FONT_ZOOM_MAX + 0.1)).toBe(FONT_ZOOM_MAX);
    expect(normalizeFontZoom(0.875)).toBe(0.88);
    expect(normalizeFontZoom(1.125)).toBe(1.13);
  });

  test("存储键与持久化/读回闭环；异常存储回落 null", () => {
    const storage = memoryStorage();
    persistFontZoom(storage, 1.29);
    expect(storage.values.get(FONT_ZOOM_STORAGE_KEY)).toBe("1.29");
    expect(readStoredFontZoom(storage)).toBe(1.29);
    expect(readStoredFontZoom(memoryStorage())).toBeNull();

    const corrupted = memoryStorage();
    corrupted.values.set(FONT_ZOOM_STORAGE_KEY, "not-a-number");
    expect(readStoredFontZoom(corrupted)).toBeNull();

    const throwing = {
      getItem: () => {
        throw new Error("storage blocked");
      },
    };
    expect(readStoredFontZoom(throwing)).toBeNull();
  });

  test("桌面缩放兜底变量按 16px 根字号基准写入", () => {
    const written: Array<[string, string]> = [];
    const rootStyle = {
      setProperty: (property: string, value: string) => {
        written.push([property, value]);
      },
    };
    applyFontZoom(rootStyle, 1.29);
    expect(written).toEqual([["--openwork-font-size", "20.64px"]]);
  });
});
