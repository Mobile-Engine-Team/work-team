import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { mobileworkPresetVersionsPath } from "@openwork/mobilework-paths";

import { readPresetVersionRecords, writePresetVersionRecord } from "./preset-versions.mjs";

/** 建好 `<home>/.mobilework` 目录并返回记录文件路径。 */
async function prepareRecordFile(home) {
  await mkdir(path.dirname(mobileworkPresetVersionsPath(home)), { recursive: true });
  return mobileworkPresetVersionsPath(home);
}

test("readPresetVersionRecords: missing file returns empty records", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-missing-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(await readPresetVersionRecords({ homeDir: home }), {});
});

test("readPresetVersionRecords: corrupt JSON warns and returns empty records", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-corrupt-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(await prepareRecordFile(home), "{ not json", "utf8");
  assert.deepEqual(await readPresetVersionRecords({ homeDir: home }), {});
});

test("readPresetVersionRecords: drops invalid entries, keeps valid ones", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-mixed-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(
    await prepareRecordFile(home),
    JSON.stringify({
      " ASSET_A ": { version: "1.2.0", checkedAt: 100, failCount: 0 },
      ASSET_B: { version: 1, checkedAt: 100 }, // version 非字符串
      ASSET_C: { version: "1.0.0", checkedAt: NaN }, // checkedAt 非有限数字
      ASSET_D: { version: "", checkedAt: 50 }, // 从未装过云包的失败退避记录，合法
      ASSET_E: { version: "1.0.0", checkedAt: 10, failCount: -3 }, // failCount 负数 → 容错为 0
      "": { version: "1.0.0", checkedAt: 1 },
    }),
    "utf8",
  );
  assert.deepEqual(await readPresetVersionRecords({ homeDir: home }), {
    ASSET_A: { version: "1.2.0", checkedAt: 100, failCount: 0 },
    ASSET_D: { version: "", checkedAt: 50, failCount: 0 },
    ASSET_E: { version: "1.0.0", checkedAt: 10, failCount: 0 },
  });
});

test("writePresetVersionRecord: round-trips and preserves other keys", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-write-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  await writePresetVersionRecord("ASSET_A", { version: "1.0.0", checkedAt: 100 }, { homeDir: home });
  await writePresetVersionRecord("ASSET_B", { version: "2.0.0", checkedAt: 200, failCount: 3 }, { homeDir: home });

  assert.deepEqual(await readPresetVersionRecords({ homeDir: home }), {
    ASSET_A: { version: "1.0.0", checkedAt: 100, failCount: 0 },
    ASSET_B: { version: "2.0.0", checkedAt: 200, failCount: 3 },
  });
});

test("writePresetVersionRecord: overwrites same key and writes pretty JSON with newline", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-overwrite-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  await writePresetVersionRecord("ASSET_A", { version: "1.0.0", checkedAt: 100 }, { homeDir: home });
  await writePresetVersionRecord("ASSET_A", { version: "1.3.0", checkedAt: 300 }, { homeDir: home });

  assert.deepEqual(await readPresetVersionRecords({ homeDir: home }), {
    ASSET_A: { version: "1.3.0", checkedAt: 300, failCount: 0 },
  });
  const raw = await readFile(await prepareRecordFile(home), "utf8");
  assert.ok(raw.endsWith("\n"));
  assert.equal(JSON.parse(raw)["ASSET_A"].version, "1.3.0");
});

test("writePresetVersionRecord: rejects empty assetId and malformed record", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-invalid-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(
    () => writePresetVersionRecord("  ", { version: "1.0.0", checkedAt: 1 }, { homeDir: home }),
    /assetId is required/,
  );
  await assert.rejects(
    // 故意缺 checkedAt 的畸形记录（运行时入参不受类型约束）。
    () => writePresetVersionRecord(
      "ASSET_A",
      /** @type {{ version: string, checkedAt: number, failCount?: number }} */ ({ version: "1.0.0" }),
      { homeDir: home },
    ),
    /record must be/,
  );
});

test("writePresetVersionRecord: concurrent upserts keep both keys (in-process serialization)", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "preset-versions-race-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writePresetVersionRecord("SEED", { version: "1.0.0", checkedAt: 1 }, { homeDir: home });

  await Promise.all([
    writePresetVersionRecord("ASSET_A", { version: "1.0.0", checkedAt: 10 }, { homeDir: home }),
    writePresetVersionRecord("ASSET_B", { version: "2.0.0", checkedAt: 20 }, { homeDir: home }),
  ]);

  const records = await readPresetVersionRecords({ homeDir: home });
  assert.deepEqual(Object.keys(records).sort(), ["ASSET_A", "ASSET_B", "SEED"]);
});
