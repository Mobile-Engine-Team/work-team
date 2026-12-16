import { describe, expect, test } from "bun:test";

import { failureModelPickerPosition } from "./failure-model-picker";

const viewport = { width: 1440, height: 900 };

describe("切换模型浮层位置", () => {
  test("按钮上方放得下时向上弹，右边缘对齐按钮", () => {
    const position = failureModelPickerPosition(
      { top: 600, right: 1200, bottom: 626 },
      viewport,
    );
    expect(position.right).toBe(240);
    expect(position.bottom).toBe(306);
    expect(position.top).toBeUndefined();
  });

  test("卡片靠近窗口顶部时改为向下弹", () => {
    const position = failureModelPickerPosition(
      { top: 200, right: 1200, bottom: 226 },
      viewport,
    );
    expect(position.top).toBe(232);
    expect(position.bottom).toBeUndefined();
    expect(position.right).toBe(240);
  });

  test("按钮贴着窗口右边缘时至少留 8px", () => {
    const position = failureModelPickerPosition(
      { top: 600, right: 1440, bottom: 626 },
      viewport,
    );
    expect(position.right).toBe(8);
  });

  test("按钮靠近左边时面板往右推，不越出窗口", () => {
    const position = failureModelPickerPosition(
      { top: 600, right: 200, bottom: 626 },
      viewport,
    );
    // 面板 318 宽 + 左右各 8 间距 → 右侧偏移最大 1440 - 318 - 8 = 1114。
    expect(position.right).toBe(1114);
  });
});
