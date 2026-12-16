// 内置 preset 动态更新——桌面侧集成测试（docs/prd/builtin-preset-dynamic-update.md §12）。
//
// 组合真实模块（engine.mjs 安装/接管/inspect + preset-versions.mjs 记录 + presets.mjs
// manifest 读取），覆盖 PRD 列出的三个集成点：
//   1. 更新安装后目录与版本记录一致（状态 B：preset 已 eager 安装 → 云包接管同名槽位）；
//   2. 记录缺失幂等自愈（记录非真相源：删/坏 → 空读，重装/重写自愈）；
//   3. 状态 C 下 preset 安装被跳过（全局池不被旧内置包覆盖；反证：不路由则冲突拒绝）。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  mobileworkExpertPackageDir,
  mobileworkGlobalAgentsDir,
  mobileworkPresetVersionsPath,
} from "@openwork/mobilework-paths";

import {
  installExpert,
  installPresetZipPackage,
  inspectPresetAssetInstallation,
} from "./engine.mjs";
import { readPresetVersionRecords, writePresetVersionRecord } from "./preset-versions.mjs";
import { readExpertCatalog } from "./expert-catalog.mjs";
import { readExpertsManifest } from "./presets.mjs";

const SLUG = "mindmap-expert";
const AGENT_ID = "mindmap-lead";
const ASSET_ID = "TEST_0000042";
const MANIFEST_VERSION = "1.0.0";
const CLOUD_VERSION = "2.0.0";

const PRESET_EXPERT_JSON = {
  slug: SLUG,
  type: "expert",
  name: "脑图生成专家",
  agent: { id: AGENT_ID },
};

// ---- 无依赖 zip 构造（与 engine.test.mjs 同款 stored-zip 实现，避免引入 zip 库）----

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = CRC32_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data, "utf8");
    const checksum = crc32(data);
    const flags = 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

/** 云端安装包 zip（同一 slug、同一 agentId，内容按入参区分版本）。 */
function cloudZip(agentContent) {
  return createStoredZip([
    { name: "expert.json", data: JSON.stringify(PRESET_EXPERT_JSON) },
    { name: `.opencode/agents/${AGENT_ID}.md`, data: agentContent },
  ]);
}

/**
 * 临时 HOME + 内置 preset 资源根：manifest（含静态 version）+ 同名内置包目录，
 * 分别驱动 presets.mjs 的 manifest 读取与 installExpert 的 preset 安装来源。
 */
async function withDynamicUpdateRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-preset-update-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousPresetsDir = process.env.MOBILEWORK_PRESETS_DIR;
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const presetsRoot = path.join(root, "presets");
  await mkdir(home, { recursive: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(path.join(presetsRoot, "experts", SLUG, ".opencode", "agents"), { recursive: true });
  await writeFile(path.join(presetsRoot, "manifest.json"), JSON.stringify({ version: 1 }));
  await writeFile(
    path.join(presetsRoot, "experts", "manifest.json"),
    JSON.stringify({ version: 1, experts: [{ id: SLUG, name: "脑图生成专家", version: MANIFEST_VERSION }] }),
  );
  await writeFile(path.join(presetsRoot, "experts", SLUG, "expert.json"), JSON.stringify(PRESET_EXPERT_JSON));
  await writeFile(path.join(presetsRoot, "experts", SLUG, ".opencode", "agents", `${AGENT_ID}.md`), "builtin v1\n");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.MOBILEWORK_PRESETS_DIR = presetsRoot;
  try {
    return await run({ root, home, workspace, presetsRoot });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousPresetsDir === undefined) delete process.env.MOBILEWORK_PRESETS_DIR;
    else process.env.MOBILEWORK_PRESETS_DIR = previousPresetsDir;
    await rm(root, { recursive: true, force: true });
  }
}

describe("builtin preset dynamic update (desktop integration)", { concurrency: false }, () => {
  it("状态 B：preset 已 eager 安装 → 云更新接管同名槽位，目录与版本记录一致", async () => {
    await withDynamicUpdateRoot(async ({ home, workspace }) => {
      // eager 预置（状态 A 时序，PRD §6.2）：输入期间内置包先装好并登记 preset 条目。
      const preset = await installExpert(workspace, SLUG, "preset");
      assert.equal(preset.ok, true);
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), `${AGENT_ID}.md`), "utf8"),
        "builtin v1\n",
      );

      // 发送时云更新（状态 B）：同名 slug 云包必须接管 preset 槽位而不是被冲突拒绝。
      const cloud = await installPresetZipPackage(workspace, cloudZip("cloud v2\n"), {
        overwrite: true,
        assetId: ASSET_ID,
        packageVersion: CLOUD_VERSION,
      });
      assert.equal(cloud.ok, true, JSON.stringify(cloud));
      assert.equal(cloud.primaryAgentId, AGENT_ID);
      // 安装成功后推进版本记录（renderer runPresetUpdates 的桌面侧落点）。
      await writePresetVersionRecord(ASSET_ID, { version: CLOUD_VERSION, checkedAt: 123 });

      // 一致性：版本记录 / 派生索引 / 统一存储目录 / 全局池内容 四方一致。
      const records = await readPresetVersionRecords();
      assert.equal(records[ASSET_ID]?.version, CLOUD_VERSION);
      const catalog = await readExpertCatalog({ homeDir: home });
      assert.equal(`preset:${SLUG}` in catalog.entries, false, "preset 条目应被云包接管移除");
      const entry = catalog.entries[`installed:${SLUG}`];
      assert.equal(entry?.assetId, ASSET_ID);
      assert.equal(entry?.packageVersion, CLOUD_VERSION);
      assert.equal(existsSync(mobileworkExpertPackageDir("preset", SLUG, home)), false);
      assert.equal(existsSync(path.join(mobileworkExpertPackageDir("installed", SLUG, home), "expert.json")), true);
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), `${AGENT_ID}.md`), "utf8"),
        "cloud v2\n",
      );
      const inspected = await inspectPresetAssetInstallation(ASSET_ID, CLOUD_VERSION);
      assert.equal(inspected.ok, true);
      assert.equal(inspected.installed, true);
      assert.equal(inspected.primaryAgentId, AGENT_ID);
    });
  });

  it("记录缺失/损坏幂等自愈：记录非真相源，inspect 不受影响，重装与重写自愈", async () => {
    await withDynamicUpdateRoot(async ({ home, workspace }) => {
      await installExpert(workspace, SLUG, "preset");
      await installPresetZipPackage(workspace, cloudZip("cloud v2\n"), {
        overwrite: true,
        assetId: ASSET_ID,
        packageVersion: CLOUD_VERSION,
      });
      await writePresetVersionRecord(ASSET_ID, { version: CLOUD_VERSION, checkedAt: 123 });

      // 记录文件被删：读取 fail-open 为空，但统一存储（真相源）不受影响。
      await rm(mobileworkPresetVersionsPath(home), { force: true });
      assert.deepEqual(await readPresetVersionRecords(), {});
      const inspected = await inspectPresetAssetInstallation(ASSET_ID, CLOUD_VERSION);
      assert.equal(inspected.installed, true);

      // 同版本重装幂等（版本键缓存 + inspect 命中语义的落盘面），记录重写自愈。
      const reinstalled = await installPresetZipPackage(workspace, cloudZip("cloud v2\n"), {
        overwrite: true,
        assetId: ASSET_ID,
        packageVersion: CLOUD_VERSION,
      });
      assert.equal(reinstalled.ok, true);
      await writePresetVersionRecord(ASSET_ID, { version: CLOUD_VERSION, checkedAt: 456 });
      assert.equal((await readPresetVersionRecords())[ASSET_ID]?.checkedAt, 456);
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), `${AGENT_ID}.md`), "utf8"),
        "cloud v2\n",
      );

      // 记录文件损坏：空读不抛错，下一次写入整体重建（坏内容不残留）。
      const versionsPath = mobileworkPresetVersionsPath(home);
      await writeFile(versionsPath, "{ corrupt", "utf8");
      assert.deepEqual(await readPresetVersionRecords(), {});
      await writePresetVersionRecord(ASSET_ID, { version: CLOUD_VERSION, checkedAt: 789 });
      const healed = JSON.parse(await readFile(versionsPath, "utf8"));
      assert.equal(healed[ASSET_ID].version, CLOUD_VERSION);
    });
  });

  it("状态 C：云版本在位时 preset 安装被跳过（全局池不被旧内置包覆盖）", async () => {
    await withDynamicUpdateRoot(async ({ home, workspace }) => {
      // 历史云更新在位：云包 v2 已装 + 版本记录 v2。
      await installPresetZipPackage(workspace, cloudZip("cloud v2\n"), {
        overwrite: true,
        assetId: ASSET_ID,
        packageVersion: CLOUD_VERSION,
      });
      await writePresetVersionRecord(ASSET_ID, { version: CLOUD_VERSION, checkedAt: 123 });

      // 状态 C 判定的桌面侧事实（renderer reuseCloudInstalledPreset 消费）：
      // manifest 静态版本 < 记录版本，且 inspect 按 assetId+记录版本命中。
      const manifest = await readExpertsManifest();
      const manifestEntry = manifest.experts.find((expert) => expert.id === SLUG);
      assert.equal(manifestEntry?.version, MANIFEST_VERSION);
      assert.ok(CLOUD_VERSION > MANIFEST_VERSION, "记录版本必须高于 manifest 静态版本");
      const inspected = await inspectPresetAssetInstallation(ASSET_ID, CLOUD_VERSION);
      assert.equal(inspected.installed, true);

      // 路由生效（跳过 preset 安装）：全局池保持云版本内容。
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), `${AGENT_ID}.md`), "utf8"),
        "cloud v2\n",
      );

      // 反证（§6.0 权威覆盖语义的现行形态）：未路由而回落 preset 安装会被
      // agent-id 冲突拒绝——池不被旧内置包覆盖，同时说明路由是必需的。
      const fallback = await installExpert(workspace, SLUG, "preset");
      assert.equal(fallback.ok, false);
      assert.match(fallback.error ?? "", /占用/);
      assert.equal(
        await readFile(path.join(mobileworkGlobalAgentsDir(home), `${AGENT_ID}.md`), "utf8"),
        "cloud v2\n",
      );
    });
  });
});
