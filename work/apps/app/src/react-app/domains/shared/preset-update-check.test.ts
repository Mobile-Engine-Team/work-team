import { describe, expect, test } from "bun:test";

import {
  checkPresetUpdates,
  PRESET_UPDATE_CHECK_BACKOFF_BASE_MS,
  type PresetUpdateCheckDependencies,
  type PresetVersionRecord,
} from "./preset-update-check";

const BASE_TIME = 1_000_000_000_000;

type WriteEntry = [assetId: string, record: PresetVersionRecord];

type HarnessOptions = {
  records?: Record<string, PresetVersionRecord>;
  /** assetId → 云端版本；缺省（undefined）表示详情请求抛错。 */
  remoteVersions?: Record<string, string>;
  /** 显式声明哪些 assetId 的详情请求挂起不返回（超时路径）。 */
  hangingAssets?: string[];
};

type Harness = {
  dependencies: PresetUpdateCheckDependencies;
  writes: WriteEntry[];
  fetched: string[];
  readCount: () => number;
  releaseTimeout: () => void;
  setNow: (ms: number) => void;
};

/** sleepFn 默认永不触发（成功路径）；releaseTimeout 显式放行超时哨兵。 */
function createHarness(options: HarnessOptions = {}): Harness {
  let nowMs = BASE_TIME;
  let readCount = 0;
  let release: () => void = () => {};
  const writes: WriteEntry[] = [];
  const fetched: string[] = [];
  const dependencies: PresetUpdateCheckDependencies = {
    readRecords: async () => {
      readCount += 1;
      return options.records ?? {};
    },
    writeRecord: async (assetId, record) => {
      writes.push([assetId, record]);
    },
    fetchRemoteVersion: async (assetId) => {
      fetched.push(assetId);
      if (options.hangingAssets?.includes(assetId)) {
        return new Promise<string>(() => {});
      }
      const version = options.remoteVersions?.[assetId];
      if (version === undefined) throw new Error("detail fetch failed");
      return version;
    },
    now: () => nowMs,
    sleepFn: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  };
  return {
    dependencies,
    writes,
    fetched,
    readCount: () => readCount,
    releaseTimeout: () => release(),
    setNow: (ms) => {
      nowMs = ms;
    },
  };
}

describe("checkPresetUpdates", () => {
  test("empty assets short-circuit with zero network calls", async () => {
    const harness = createHarness();
    const result = await checkPresetUpdates({ assets: [] }, harness.dependencies);
    expect(result).toEqual({ status: "no-update" });
    expect(harness.fetched).toEqual([]);
    expect(harness.readCount()).toBe(0);
    expect(harness.writes).toEqual([]);
  });

  test("deduplicates repeated assetIds into a single fetch", async () => {
    const harness = createHarness({ remoteVersions: { a1: "1.0.0" } });
    const result = await checkPresetUpdates(
      {
        assets: [
          { assetId: "a1", manifestVersion: "1.0.0" },
          { assetId: " a1 ", manifestVersion: "1.0.0" },
        ],
      },
      harness.dependencies,
    );
    expect(result).toEqual({ status: "no-update" });
    expect(harness.fetched).toEqual(["a1"]);
  });

  test("remote newer than manifest → update-available without writing the record", async () => {
    const harness = createHarness({ remoteVersions: { a1: "1.1.0" } });
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "V1.0.0" }] },
      harness.dependencies,
    );
    expect(result).toEqual({
      status: "update-available",
      updates: [{ assetId: "a1", localVersion: "V1.0.0", latestVersion: "1.1.0" }],
    });
    expect(harness.writes).toEqual([]);
  });

  test("remote equal → no-update and records a successful check", async () => {
    const harness = createHarness({ remoteVersions: { a1: "1.0.0" } });
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(result).toEqual({ status: "no-update" });
    expect(harness.writes).toEqual([
      ["a1", { version: "", checkedAt: BASE_TIME, failCount: 0 }],
    ]);
  });

  test("missing remote version (empty string) fails open and backs off", async () => {
    const harness = createHarness({ remoteVersions: { a1: "" } });
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(result).toEqual({ status: "no-update" });
    expect(harness.writes).toEqual([
      ["a1", { version: "", checkedAt: BASE_TIME, failCount: 1 }],
    ]);
  });

  test("fetch rejection is treated as a failed check", async () => {
    const harness = createHarness();
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(result).toEqual({ status: "no-update" });
    expect(harness.writes).toEqual([
      ["a1", { version: "", checkedAt: BASE_TIME, failCount: 1 }],
    ]);
  });

  test("readRecords failure fails open without any fetch", async () => {
    const fetched: string[] = [];
    const dependencies: PresetUpdateCheckDependencies = {
      readRecords: () => Promise.reject(new Error("ipc broken")),
      writeRecord: async () => {},
      fetchRemoteVersion: async (assetId) => {
        fetched.push(assetId);
        return "9.9.9";
      },
      now: () => BASE_TIME,
      sleepFn: () => new Promise<void>(() => {}),
    };
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      dependencies,
    );
    expect(result).toEqual({ status: "no-update" });
    expect(fetched).toEqual([]);
  });

  test("recent successful check does not suppress a re-check (no TTL)", async () => {
    const harness = createHarness({
      records: { a1: { version: "1.0.0", checkedAt: BASE_TIME, failCount: 0 } },
      remoteVersions: { a1: "9.9.9" },
    });
    harness.setNow(BASE_TIME + 1);
    const result = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(result).toEqual({
      status: "update-available",
      updates: [{ assetId: "a1", localVersion: "1.0.0", latestVersion: "9.9.9" }],
    });
    expect(harness.fetched).toEqual(["a1"]);
  });

  test("failed checks back off exponentially and re-check after the window", async () => {
    const harness = createHarness({
      records: { a1: { version: "", checkedAt: BASE_TIME, failCount: 2 } },
      remoteVersions: { a1: "1.0.0" },
    });
    // failCount=2 → 窗口 = base * 2^(2-1)。
    const window = PRESET_UPDATE_CHECK_BACKOFF_BASE_MS * 2;
    harness.setNow(BASE_TIME + window - 1);
    const suppressed = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(suppressed).toEqual({ status: "no-update" });
    expect(harness.fetched).toEqual([]);

    harness.setNow(BASE_TIME + window);
    const retried = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(retried).toEqual({ status: "no-update" });
    expect(harness.fetched).toEqual(["a1"]);
    expect(harness.writes).toEqual([
      ["a1", { version: "", checkedAt: BASE_TIME + window, failCount: 0 }],
    ]);
  });

  test("effective local version is max(manifest, record) — cloud record wins", async () => {
    const harness = createHarness({
      records: { a1: { version: "1.3.0", checkedAt: 0, failCount: 0 } },
      remoteVersions: { a1: "1.2.0" },
    });
    const older = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harness.dependencies,
    );
    expect(older).toEqual({ status: "no-update" });

    const harnessNewer = createHarness({
      records: { a1: { version: "1.3.0", checkedAt: 0, failCount: 0 } },
      remoteVersions: { a1: "1.4.0" },
    });
    const newer = await checkPresetUpdates(
      { assets: [{ assetId: "a1", manifestVersion: "1.0.0" }] },
      harnessNewer.dependencies,
    );
    expect(newer).toEqual({
      status: "update-available",
      updates: [{ assetId: "a1", localVersion: "1.3.0", latestVersion: "1.4.0" }],
    });
  });

  test("mixed send: every no-failure asset is checked; only the newer one yields an update", async () => {
    const harness = createHarness({
      records: {
        fresh: { version: "", checkedAt: BASE_TIME, failCount: 0 },
      },
      remoteVersions: { stale: "1.1.0" },
    });
    const result = await checkPresetUpdates(
      {
        assets: [
          { assetId: "fresh", manifestVersion: "1.0.0" },
          { assetId: "stale", manifestVersion: "1.0.0" },
        ],
      },
      harness.dependencies,
    );
    expect(result).toEqual({
      status: "update-available",
      updates: [{ assetId: "stale", localVersion: "1.0.0", latestVersion: "1.1.0" }],
    });
    // fresh 详情失败（fail-open）也照样发起检查；stale 判需更新。
    expect(harness.fetched).toEqual(expect.arrayContaining(["fresh", "stale"]));
    expect(harness.writes).toContainEqual([
      "fresh",
      { version: "", checkedAt: BASE_TIME, failCount: 1 },
    ]);
  });

  test("3s timeout fails open and records failCount for in-flight assets only", async () => {
    const harness = createHarness({
      records: {},
      remoteVersions: { fast: "1.0.0" },
      hangingAssets: ["slow"],
    });
    const pending = checkPresetUpdates(
      {
        assets: [
          { assetId: "fast", manifestVersion: "1.0.0" },
          { assetId: "slow", manifestVersion: "1.0.0" },
        ],
      },
      harness.dependencies,
    );
    // 让 fast 完成、slow 挂起后再放行超时哨兵。
    await new Promise((resolve) => setTimeout(resolve, 0));
    harness.releaseTimeout();
    const result = await pending;
    expect(result).toEqual({ status: "no-update" });
    expect(harness.fetched).toEqual(["fast", "slow"]);
    expect(harness.writes).toContainEqual([
      "fast",
      { version: "", checkedAt: BASE_TIME, failCount: 0 },
    ]);
    expect(harness.writes).toContainEqual([
      "slow",
      { version: "", checkedAt: BASE_TIME, failCount: 1 },
    ]);
  });
});
