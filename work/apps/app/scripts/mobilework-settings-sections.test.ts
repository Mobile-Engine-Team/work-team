import { describe, expect, test } from "bun:test";

import {
  getMwSettingsSections,
  isMwSettingsSectionKey,
} from "../src/react-app/domains/settings/mobilework/sections";

describe("设置导航分区", () => {
  test("固定 8 项且不含已下线的「应用管理」（apps）", () => {
    const keys = getMwSettingsSections().map((section) => section.key);
    expect(keys).toEqual([
      "account",
      "system",
      "memory",
      "models",
      "personalization",
      "software",
      "security",
      "help",
    ]);
    expect(keys).not.toContain("apps");
  });

  test("apps 不再是合法分区键（深链/外部传入回退 account）", () => {
    expect(isMwSettingsSectionKey("apps")).toBe(false);
    expect(isMwSettingsSectionKey("account")).toBe(true);
  });
});
