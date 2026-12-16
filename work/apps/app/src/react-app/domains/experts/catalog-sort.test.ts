import { describe, expect, test } from "bun:test";

import { sortCatalogEntries, sortInstalledCatalogEntries, type CatalogSortable } from "./catalog-sort";

const item = (id: string, overrides: CatalogSortable = {}): CatalogSortable & { id: string } => ({
  id,
  ...overrides,
});

describe("sortCatalogEntries", () => {
  test("comprehensive pins featured then 能力中台, then usage / downloads / createdTime", () => {
    const sorted = sortCatalogEntries([
      item("old", { usageCount: 1, downloadCount: 1, createdTime: "2024-01-01T00:00:00.000Z" }),
      item("hot-usage", { usageCount: 90, downloadCount: 1, createdTime: "2024-01-01T00:00:00.000Z" }),
      item("hub", { sourceChannel: "zhongtai_skill_hub", usageCount: 2 }),
      item("featured", { isFeatured: true, usageCount: 0 }),
      item("newer", { usageCount: 1, downloadCount: 1, createdTime: "2025-01-01T00:00:00.000Z" }),
      item("more-downloads", { usageCount: 1, downloadCount: 40, createdTime: "2024-01-01T00:00:00.000Z" }),
    ], "comprehensive");
    expect(sorted.map((entry) => entry.id)).toEqual([
      "featured",
      "hub",
      "hot-usage",
      "more-downloads",
      "newer",
      "old",
    ]);
  });

  test("hot sorts by usageCount descending and keeps original order on ties", () => {
    const sorted = sortCatalogEntries([
      item("a", { usageCount: 3 }),
      item("b", { usageCount: 10 }),
      item("c", { usageCount: 3 }),
      item("d", { usageCount: 8 }),
    ], "hot");
    expect(sorted.map((entry) => entry.id)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("sortInstalledCatalogEntries", () => {
  // 用泛型 + 展开，避免对象字面量对 CatalogSortable（全可选字段的弱类型）做多余属性检查。
  const entry = <T extends Record<string, unknown>>(id: string, fields: T): CatalogSortable & { id: string } & T => ({
    id,
    ...fields,
  });
  const at = (id: string, acquiredAtMs?: number) => entry(id, { acquiredAtMs });
  const sort = (entries: ReturnType<typeof at>[]) =>
    sortInstalledCatalogEntries(entries, "comprehensive", (entry) => entry.acquiredAtMs);

  test("comprehensive sorts by acquired time descending, newest first", () => {
    expect(sort([
      at("old", 100),
      at("newest", 300),
      at("middle", 200),
    ]).map((entry) => entry.id)).toEqual(["newest", "middle", "old"]);
  });

  test("uploadedAt wins over installedAt (re-import floats, symmetric with market reinstall)", () => {
    const sorted = sortInstalledCatalogEntries([
      entry("market-fresh", { uploadedAtMs: undefined, installedAtMs: 400 }),
      entry("re-imported", { uploadedAtMs: 500, installedAtMs: 100 }),
    ], "comprehensive", (item) => item.uploadedAtMs ?? item.installedAtMs);
    expect(sorted.map((entry) => entry.id)).toEqual(["re-imported", "market-fresh"]);
  });

  test("missing timestamp falls last and keeps original order among untimed entries", () => {
    expect(sort([
      at("legacy-b"),
      at("fresh", 100),
      at("legacy-a"),
    ]).map((entry) => entry.id)).toEqual(["fresh", "legacy-b", "legacy-a"]);
  });

  test("ties keep original interface order", () => {
    expect(sort([
      at("first", 100),
      at("second", 100),
      at("third", 100),
    ]).map((entry) => entry.id)).toEqual(["first", "second", "third"]);
  });

  test("hot mode delegates to usageCount ordering, ignoring acquired time", () => {
    const sorted = sortInstalledCatalogEntries([
      entry("recent", { usageCount: 1, acquiredAtMs: 999 }),
      entry("popular", { usageCount: 50, acquiredAtMs: 1 }),
    ], "hot", (item) => item.acquiredAtMs);
    expect(sorted.map((entry) => entry.id)).toEqual(["popular", "recent"]);
  });
});
