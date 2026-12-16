import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sessionSurfaceSource = readFileSync(join(import.meta.dir, "session-surface.tsx"), "utf8");

describe("SessionSurface snapshot seeding contract", () => {
  test("缓存命中或同 queryKey 重挂载只消费快照，不二次播种生命周期", () => {
    expect(sessionSurfaceSource).not.toContain("seededSnapshotRef");

    const seedCalls = sessionSurfaceSource
      .split("\n")
      .filter((line) => line.includes("seedSessionState("));

    expect(seedCalls).toHaveLength(2);
    for (const call of seedCalls) {
      expect(call).toContain("{ runGenerationAtReadStart }");
    }
  });
});
