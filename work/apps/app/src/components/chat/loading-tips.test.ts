import { describe, expect, test } from "bun:test";

import { LOADING_TIPS, pickLoadingTip } from "./loading-tips";

const TONES = ["concise", "rigorous", "friendly"] as const;

describe("LOADING_TIPS 文案池", () => {
  test("三档语调池均非空", () => {
    for (const tone of TONES) {
      expect(LOADING_TIPS[tone].length).toBeGreaterThan(0);
    }
  });

  test("所有条目均为非空字符串", () => {
    for (const pool of Object.values(LOADING_TIPS)) {
      for (const tip of pool) {
        expect(tip.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe("pickLoadingTip", () => {
  test("按 tone 路由：抽取结果属于对应池", () => {
    for (const tone of TONES) {
      for (let i = 0; i < 50; i++) {
        const { index, text } = pickLoadingTip(tone, null);
        expect(LOADING_TIPS[tone][index]).toBe(text);
      }
    }
  });

  test("previousIndex 为 null 时随机取，索引合法", () => {
    for (let i = 0; i < 100; i++) {
      const { index, text } = pickLoadingTip("friendly", null);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(LOADING_TIPS.friendly.length);
      expect(LOADING_TIPS.friendly[index]).toBe(text);
    }
  });

  test("与上一条相同时顺延取下一条：任一上一条出发都抽不到同一条（环形）", () => {
    const pool = LOADING_TIPS.concise;
    for (let previous = 0; previous < pool.length; previous++) {
      for (let i = 0; i < 200; i++) {
        const { index, text } = pickLoadingTip("concise", previous);
        expect(index).not.toBe(previous);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(pool.length);
        expect(pool[index]).toBe(text);
      }
    }
  });

  test("previousIndex 为首尾边界（0 和 length-1）时环形顺延正确", () => {
    const pool = LOADING_TIPS.rigorous;
    const last = pool.length - 1;
    // previous=0 时顺延只可能落 1..last；previous=last 时起点 last 顺延回 0，其余任意
    for (let i = 0; i < 200; i++) {
      const fromFirst = pickLoadingTip("rigorous", 0);
      expect(fromFirst.index).not.toBe(0);
      const fromLast = pickLoadingTip("rigorous", last);
      expect(fromLast.index).toBeGreaterThanOrEqual(0);
      expect(fromLast.index).toBeLessThan(pool.length);
    }
  });
});
