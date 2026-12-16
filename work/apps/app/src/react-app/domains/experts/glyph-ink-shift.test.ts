import { describe, expect, test } from "bun:test";

import { glyphShiftToCenterInk } from "./glyph-ink-shift";

describe("glyphShiftToCenterInk", () => {
  test("只占中线、墨迹中心低于行盒中心时向上移", () => {
    // 行盒 20px，基线距顶 16px，墨迹高 10px 落在基线之上：中心在 11，行盒中心在 10。
    expect(glyphShiftToCenterInk(20, 16, 10, 0)).toBe(-1);
  });

  test("带上伸部、墨迹中心高于行盒中心时向下移", () => {
    // 基线偏下、上伸几乎顶到行盒顶部：墨迹中心 8.5，需要下移 1.5。
    expect(glyphShiftToCenterInk(20, 16, 15, 0)).toBe(1.5);
  });

  test("带下伸部、墨迹中心低于行盒中心时向上移", () => {
    // 下伸 6px 把墨迹中心拉到 14，需要上移 4。
    expect(glyphShiftToCenterInk(20, 16, 10, 6)).toBe(-4);
  });

  test("没有墨迹尺寸时不平移", () => {
    expect(glyphShiftToCenterInk(20, 16, 0, 0)).toBe(0);
  });
});
