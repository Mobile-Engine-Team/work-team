// Unit tests for knowledge-cloud-sync.mjs — mobilework-knowledge 必装系统技能的
// 云端定时同步（每 key 单独 resolve、mtime 基线门控、状态 updateTime 对比、
// 启动回滚自愈、原子写）。
//
// 覆盖：
// - 首次同步磁盘文件缺失 → 写云端并记状态（含请求体格式断言）
// - 已同步条目 updateTime 变新 → 替换；变旧 → 跳过（不降版）
// - 已同步条目磁盘漂移（启动回滚）→ 自愈重写
// - 磁盘内容相同 → 不写（写次数断言）
// - 单 key 接口失败 → 跳过该 key、其他 key 不受影响、状态不污染
// - 未登录（token 空）→ 整轮跳过
// - 首次无记录门控 = 固定纪元基线 2026-01-01T00:00:00（不看任何本地时间源）：
//   · 云端 updateTime > 纪元 → 写入（即便磁盘 mtime 比云端还新）
//   · 云端 updateTime == 纪元 → 只记基线（值为纪元常量）不写
//   · 磁盘缺失 → 写云端
// - 基线条目门控是状态里的基线 updateTime（不是 mtime）：
//   · 云端 updateTime > 基线记录（即便旧于 mtime）→ 写入
//   · 重启刷新 mtime 后云端 updateTime 新于基线记录 → 必须写入（缺陷回归）
//   · 磁盘漂移 → 只重新基线，updateTime 保持基线值
//   · 云端 updateTime 未超基线记录 → 不写（无论 mtime 如何）
// - 毫秒比较回归：同一时刻的不同字符串形式（...12.000 vs ...12）判定为
//   「相同」并自愈重写，不误判「变旧」
// - 云端返回空内容 → 该 key 失败、磁盘与状态均不变
// - 状态条目字段损坏（类型错误/不可解析）→ 按无记录走首次分支
// - updateTime 解析失败 → 该 key 失败、不动状态
// - 开关 MOBILEWORK_KNOWLEDGE_SYNC_ENABLED=0 → start 不建定时器、单轮
//   skipped:"disabled" 零请求零写盘；还原后 start 正常建定时器
// - MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS 覆盖生效
// - start/stop 定时器幂等
//
// 所有路径（技能目录 / 状态文件）经依赖注入指向临时目录，fetch 经
// setIntranetFetchForTest 桩替换，mtime 经 fs.utimes 控制——不触碰真实
// ~/.mobilework。

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

import { setIntranetFetchForTest } from "./intranet-fetch.mjs";
import { writeFileDurable } from "./atomic-write.mjs";

// 与 oidc-timer.test.mjs 同款：替换全局定时器函数以观测 start/stop 行为。
function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}
import {
  FIRST_RUN_BASELINE_UPDATE_TIME,
  KNOWLEDGE_CLOUD_KEY_FILES,
  KNOWLEDGE_SYNC_INTERVAL_MS,
  knowledgeSyncIntervalMs,
  runKnowledgeCloudSyncOnce,
  startKnowledgeCloudSync,
  stopKnowledgeCloudSync,
} from "./knowledge-cloud-sync.mjs";

const FIXED_NOW = 1_800_000_000_000;
const CLOUD_URL = "http://cloud-config.test/resolve";

const KEYS = Object.keys(KNOWLEDGE_CLOUD_KEY_FILES);
// 无时区本地时间字符串（与云端 updateTime 格式一致），按本地时区解析。
const MTIME_BASELINE = new Date("2026-09-20T00:00:00");
const CLOUD_NEWER_THAN_DISK = "2026-09-22T00:00:00.000000";

function sha256Hex(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function cloudResponse(key, content, updateTime) {
  return new Response(JSON.stringify({
    code: 200,
    message: "success",
    data: {
      updateTime,
      encryptedConfig: {
        ciphertext: JSON.stringify({ [key]: content }),
        iv: null,
        salt: null,
        tag: null,
      },
    },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

/**
 * 按 key 路由的 fetch 桩。entries: { [key]: { content, updateTime } }，
 * failKeys 里的 key 抛网络错误。返回 { handler, requests }，requests 记录
 * 每次调用的请求体。
 */
function makeFetchStub(entries, failKeys = []) {
  const requests = [];
  const handler = async (url, init) => {
    assert.equal(url, CLOUD_URL);
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push(body);
    const key = Array.isArray(body.configKey) ? body.configKey[0] : "";
    if (failKeys.includes(key)) throw new Error(`network down for ${key}`);
    const entry = entries[key];
    if (!entry) return new Response("not found", { status: 404 });
    return cloudResponse(key, entry.content, entry.updateTime);
  };
  return { handler, requests };
}

function fullEntries(updateTime, prefix = "cloud") {
  return Object.fromEntries(KEYS.map((key) => [key, { content: `${prefix}:${key}`, updateTime }]));
}

describe("knowledge-cloud-sync", () => {
  let tmp;
  let skillDir;
  let stateFile;

  function makeDeps(overrides = {}) {
    return {
      captureScope: () => ({ assertCurrent: () => {}, write: (operation) => operation() }),
      tokenResolver: async () => "test-token",
      resolveUrl: () => CLOUD_URL,
      skillDir: () => skillDir,
      stateFile: () => stateFile,
      now: () => FIXED_NOW,
      log: { info: () => {}, warn: () => {} },
      ...overrides,
    };
  }

  async function readState() {
    return JSON.parse(await readFile(stateFile, "utf8"));
  }

  function skillFile(relativePath) {
    return path.join(skillDir, relativePath);
  }

  /** 预置本地（内置包形态）文件并把 mtime 钉到 MTIME_BASELINE。 */
  async function seedBuiltinFiles() {
    for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
      const file = skillFile(relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `builtin:${key}`, "utf8");
      await utimes(file, MTIME_BASELINE, MTIME_BASELINE);
    }
  }

  let savedSyncEnabled;
  let savedSyncInterval;

  beforeEach(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "knowledge-cloud-sync-"));
    skillDir = path.join(tmp, "skills", "mobilework-knowledge");
    stateFile = path.join(tmp, "knowledge-cloud-sync.json");
    // 保存开关/间隔 env，用例改动后在 afterEach 还原，避免污染其他用例。
    savedSyncEnabled = process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED;
    savedSyncInterval = process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS;
    delete process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED;
    delete process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS;
  });

  afterEach(async () => {
    setIntranetFetchForTest(undefined);
    stopKnowledgeCloudSync();
    if (savedSyncEnabled === undefined) delete process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED;
    else process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED = savedSyncEnabled;
    if (savedSyncInterval === undefined) delete process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS;
    else process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS = savedSyncInterval;
    await rm(tmp, { recursive: true, force: true });
  });

  it("首次同步磁盘文件缺失 → 写入 7 个文件并记状态（applied=true）", async () => {
    const { handler, requests } = makeFetchStub(fullEntries("2026-09-20T10:00:00.000000"));
    setIntranetFetchForTest(handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.equal(result.skipped, null);
    assert.deepEqual(result.failed, []);
    assert.equal(result.written.length, KEYS.length);
    for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
      assert.equal(await readFile(skillFile(relativePath), "utf8"), `cloud:${key}`);
    }
    // 请求体格式：{token, requestId, configType:"text", configKey:[key]}。
    assert.equal(requests.length, KEYS.length);
    for (const body of requests) {
      assert.equal(body.token, "test-token");
      assert.equal(body.configType, "text");
      assert.equal(body.configKey.length, 1);
      assert.equal(typeof body.requestId, "string");
    }
    const state = await readState();
    assert.equal(Object.keys(state.keys).length, KEYS.length);
    for (const key of KEYS) {
      assert.equal(state.keys[key].updateTime, "2026-09-20T10:00:00.000000");
      assert.equal(state.keys[key].syncedAt, new Date(FIXED_NOW).toISOString());
      assert.equal(state.keys[key].contentSha256, sha256Hex(`cloud:${key}`));
      assert.equal(state.keys[key].applied, true);
    }
  });

  it("已同步条目：updateTime 变新 → 替换；变旧 → 跳过（不降版）", async () => {
    const entries = fullEntries("2026-09-20T10:00:00.000000");
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    entries.SKILL = { content: "cloud:SKILL:v2", updateTime: "2026-09-21T10:00:00.000000" };
    entries["faq-login"] = { content: "cloud:faq-login:old", updateTime: "2026-09-19T10:00:00.000000" };
    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, ["SKILL"]);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "cloud:SKILL:v2");
    assert.equal(await readFile(skillFile("references/faq-login.md"), "utf8"), "cloud:faq-login");
    const state = await readState();
    assert.equal(state.keys.SKILL.updateTime, "2026-09-21T10:00:00.000000");
    assert.equal(state.keys["faq-login"].updateTime, "2026-09-20T10:00:00.000000");
  });

  it("已同步条目：updateTime 相同但磁盘被启动回滚 → 自愈重写云端内容", async () => {
    const stub = makeFetchStub(fullEntries("2026-09-20T10:00:00.000000"));
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    // 模拟启动覆盖对账：内置包字节盖回云端写过的内容。
    await writeFile(skillFile("references/faq-security.md"), "builtin-old-content", "utf8");

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, ["faq-security"]);
    assert.equal(await readFile(skillFile("references/faq-security.md"), "utf8"), "cloud:faq-security");
    const state = await readState();
    assert.equal(state.keys["faq-security"].updateTime, "2026-09-20T10:00:00.000000");
    assert.equal(state.keys["faq-security"].applied, true);
  });

  it("磁盘内容相同 → 不写（写次数断言）", async () => {
    const stub = makeFetchStub(fullEntries("2026-09-20T10:00:00.000000"));
    setIntranetFetchForTest(stub.handler);
    const writtenFiles = [];
    const deps = makeDeps({
      writeFile: async (file, content) => {
        writtenFiles.push(file);
        await writeFileDurable(file, content);
      },
    });
    const skillWrites = () => writtenFiles.filter((file) => file.startsWith(skillDir)).length;

    await runKnowledgeCloudSyncOnce(deps);
    assert.equal(skillWrites(), KEYS.length);

    const result = await runKnowledgeCloudSyncOnce(deps);
    assert.deepEqual(result.written, []);
    // 第二轮无任何写盘（内容一致 → 不写文件、状态不变也不重写状态文件）。
    assert.equal(writtenFiles.length, KEYS.length + 1);
    assert.equal(skillWrites(), KEYS.length);
  });

  it("单 key 接口失败 → 跳过该 key、其他 key 不受影响、状态不污染", async () => {
    const stub = makeFetchStub(fullEntries("2026-09-20T10:00:00.000000"), ["faq-models"]);
    setIntranetFetchForTest(stub.handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.failed, ["faq-models"]);
    assert.equal(result.written.length, KEYS.length - 1);
    assert.equal(existsSync(skillFile("references/faq-models.md")), false);
    for (const key of KEYS) {
      if (key === "faq-models") continue;
      assert.equal(await readFile(skillFile(KNOWLEDGE_CLOUD_KEY_FILES[key]), "utf8"), `cloud:${key}`);
    }
    const state = await readState();
    assert.equal(Object.keys(state.keys).length, KEYS.length - 1);
    assert.equal(state.keys["faq-models"], undefined);

    // 下轮恢复后该 key 正常补上。
    const recovered = makeFetchStub(fullEntries("2026-09-20T10:00:00.000000"));
    setIntranetFetchForTest(recovered.handler);
    const retry = await runKnowledgeCloudSyncOnce(makeDeps());
    assert.deepEqual(retry.failed, []);
    assert.deepEqual(retry.written, ["faq-models"]);
    assert.equal(await readFile(skillFile("references/faq-models.md"), "utf8"), "cloud:faq-models");
  });

  it("未登录（token 空）→ 整轮跳过，不发请求不写盘", async () => {
    let fetchCalls = 0;
    setIntranetFetchForTest(async () => {
      fetchCalls += 1;
      throw new Error("must not be called");
    });

    const result = await runKnowledgeCloudSyncOnce(makeDeps({ tokenResolver: async () => "" }));

    assert.equal(result.skipped, "no-token");
    assert.equal(fetchCalls, 0);
    assert.equal(existsSync(skillDir), false);
    assert.equal(existsSync(stateFile), false);
  });

  it("首次无记录 + 云端 updateTime 新于纪元 → 写入（即便磁盘 mtime 比云端还新）", async () => {
    await seedBuiltinFiles();
    // 磁盘 mtime（模拟重启刷新，2026-09-24）比云端 updateTime 还新——首次门控
    // 是固定纪元基线，不看 mtime：云端（2026-09-22）新于纪元 → 写。
    for (const relativePath of Object.values(KNOWLEDGE_CLOUD_KEY_FILES)) {
      await utimes(skillFile(relativePath), new Date("2026-09-24T00:00:00"), new Date("2026-09-24T00:00:00"));
    }
    const stub = makeFetchStub(fullEntries(CLOUD_NEWER_THAN_DISK));
    setIntranetFetchForTest(stub.handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.equal(result.written.length, KEYS.length);
    for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
      assert.equal(await readFile(skillFile(relativePath), "utf8"), `cloud:${key}`);
    }
    const state = await readState();
    for (const key of KEYS) {
      assert.equal(state.keys[key].applied, true);
      assert.equal(state.keys[key].updateTime, CLOUD_NEWER_THAN_DISK);
    }
  });

  it("首次无记录 + 云端 updateTime 等于纪元 → 只记基线（值为纪元常量）不写", async () => {
    await seedBuiltinFiles();
    const stub = makeFetchStub(fullEntries(FIRST_RUN_BASELINE_UPDATE_TIME));
    setIntranetFetchForTest(stub.handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, []);
    assert.deepEqual(result.failed, []);
    for (const relativePath of Object.values(KNOWLEDGE_CLOUD_KEY_FILES)) {
      assert.equal(await readFile(skillFile(relativePath), "utf8").then(
        (content) => content.startsWith("builtin:"),
      ), true);
    }
    const state = await readState();
    assert.equal(Object.keys(state.keys).length, KEYS.length);
    for (const key of KEYS) {
      assert.equal(state.keys[key].applied, false);
      assert.equal(state.keys[key].updateTime, FIRST_RUN_BASELINE_UPDATE_TIME);
      assert.equal(state.keys[key].contentSha256, sha256Hex(`builtin:${key}`));
    }
  });

  // 回归：基线条目的门控是状态里的基线 updateTime，不是磁盘 mtime。
  it("基线条目云端后来更新（updateTime > 基线记录，即便旧于 mtime）→ 写入并转为已同步", async () => {
    await seedBuiltinFiles();
    const entries = fullEntries(FIRST_RUN_BASELINE_UPDATE_TIME);
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());
    assert.equal((await readState()).keys.SKILL.applied, false);

    // 云端只更新一个 key：updateTime 新于基线记录（纪元常量）——基线门控必须放行。
    const cloudNewerThanBaseline = "2026-09-19T12:00:00.000000";
    entries.SKILL = { content: "cloud:SKILL:v2", updateTime: cloudNewerThanBaseline };
    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, ["SKILL"]);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "cloud:SKILL:v2");
    const state = await readState();
    assert.equal(state.keys.SKILL.applied, true);
    assert.equal(state.keys.SKILL.updateTime, cloudNewerThanBaseline);
    assert.equal(state.keys.SKILL.contentSha256, sha256Hex("cloud:SKILL:v2"));
    // 其余 key 仍是基线条目。
    assert.equal(state.keys["faq-login"].applied, false);
  });

  // 回归：重启对账整目录 staging+rename 会把全部文件 mtime 刷成重启时刻，
  // mtime 比云端 updateTime 新不能把这次更新永久挡住。
  it("基线条目 + 重启刷新 mtime 后云端 updateTime 新于基线记录 → 必须写入", async () => {
    await seedBuiltinFiles();
    const entries = fullEntries(FIRST_RUN_BASELINE_UPDATE_TIME);
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());
    assert.equal((await readState()).keys.SKILL.applied, false);

    // 模拟 App 重启：启动对账整目录替换，全部文件 mtime 刷成重启时刻（当前真实
    // 时间，远新于云端 updateTime）。
    for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
      await writeFile(skillFile(relativePath), `builtin:${key}`, "utf8");
    }
    // 云端随后发布更新：updateTime 新于基线记录、但旧于被刷新的 mtime。
    const cloudPublished = "2026-09-19T12:00:00.000000";
    entries.SKILL = { content: "cloud:SKILL:published", updateTime: cloudPublished };
    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, ["SKILL"]);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "cloud:SKILL:published");
    const state = await readState();
    assert.equal(state.keys.SKILL.applied, true);
    assert.equal(state.keys.SKILL.updateTime, cloudPublished);
  });

  it("基线条目磁盘漂移（用户手改）→ 只重新基线不写云端，updateTime 保持基线值", async () => {
    await seedBuiltinFiles();
    const entries = fullEntries(FIRST_RUN_BASELINE_UPDATE_TIME);
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    // 用户手改 SKILL.md（mtime 刷成当前真实时间）；云端 updateTime 不变。
    await writeFile(skillFile("SKILL.md"), "user-edit", "utf8");

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, []);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "user-edit");
    const state = await readState();
    assert.equal(state.keys.SKILL.applied, false);
    assert.equal(state.keys.SKILL.contentSha256, sha256Hex("user-edit"));
    // 关键：基线 updateTime 不跟进云端当前值，否则「云端 > 基线记录」永不成立。
    assert.equal(state.keys.SKILL.updateTime, FIRST_RUN_BASELINE_UPDATE_TIME);
  });

  it("基线条目云端 updateTime 未超过基线记录 → 不写（无论 mtime 如何）", async () => {
    await seedBuiltinFiles();
    const stub = makeFetchStub(fullEntries(FIRST_RUN_BASELINE_UPDATE_TIME));
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    // 模拟 App 重启刷新全部 mtime，云端 updateTime 未变。
    for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
      await writeFile(skillFile(relativePath), `builtin:${key}`, "utf8");
    }
    const second = await runKnowledgeCloudSyncOnce(makeDeps());
    const third = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(second.written, []);
    assert.deepEqual(third.written, []);
    for (const key of KEYS) {
      assert.equal(await readFile(skillFile(KNOWLEDGE_CLOUD_KEY_FILES[key]), "utf8"), `builtin:${key}`);
    }
    const state = await readState();
    for (const key of KEYS) {
      assert.equal(state.keys[key].applied, false);
      assert.equal(state.keys[key].updateTime, FIRST_RUN_BASELINE_UPDATE_TIME);
    }
  });

  // 回归：毫秒比较——同一时刻的不同字符串形式（...12.000 vs ...12）判定为
  // 「相同」，旧字符串字典序会误判「变旧」而跳过重写。
  it("已同步条目：云端 updateTime 为同一时刻的无毫秒形式 → 仍判定相同并自愈重写", async () => {
    const entries = fullEntries("2026-09-23T20:21:12.000");
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    // 模拟启动回滚漂移；云端 updateTime 换成同一时刻的无毫秒形式。
    await writeFile(skillFile("SKILL.md"), "builtin-old-content", "utf8");
    entries.SKILL = { content: "cloud:SKILL", updateTime: "2026-09-23T20:21:12" };
    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.written, ["SKILL"]);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "cloud:SKILL");
    const state = await readState();
    assert.equal(state.keys.SKILL.applied, true);
  });

  it("云端返回空内容 → 该 key 失败、磁盘文件与状态均不变", async () => {
    const entries = fullEntries("2026-09-20T10:00:00.000000");
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);
    await runKnowledgeCloudSyncOnce(makeDeps());

    entries.SKILL = { content: "   ", updateTime: "2026-09-21T10:00:00.000000" };
    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.failed, ["SKILL"]);
    assert.deepEqual(result.written, []);
    assert.equal(await readFile(skillFile("SKILL.md"), "utf8"), "cloud:SKILL");
    const state = await readState();
    assert.equal(state.keys.SKILL.updateTime, "2026-09-20T10:00:00.000000");
    assert.equal(state.keys.SKILL.contentSha256, sha256Hex("cloud:SKILL"));
  });

  it("状态条目字段损坏（类型错误/不可解析）→ 按无记录走首次分支", async () => {
    await seedBuiltinFiles();
    await writeFile(stateFile, JSON.stringify({
      version: 1,
      keys: {
        // 类型错误：被 readSyncState 直接丢弃。
        SKILL: { updateTime: 12345, contentSha256: "x", applied: true },
        // 字符串但不可解析：prevMs 为 NaN，按无记录处理。
        "faq-login": { updateTime: "not-a-date", contentSha256: "x", applied: true },
        // applied 不是 boolean：被 readSyncState 直接丢弃。
        "faq-install": { updateTime: "2026-01-01T00:00:00", contentSha256: "x", applied: "yes" },
      },
    }), "utf8");
    const stub = makeFetchStub(fullEntries(CLOUD_NEWER_THAN_DISK));
    setIntranetFetchForTest(stub.handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.equal(result.written.length, KEYS.length);
    for (const key of ["SKILL", "faq-login", "faq-install"]) {
      assert.equal(await readFile(skillFile(KNOWLEDGE_CLOUD_KEY_FILES[key]), "utf8"), `cloud:${key}`);
    }
    const state = await readState();
    for (const key of KEYS) {
      assert.equal(state.keys[key].applied, true);
      assert.equal(state.keys[key].updateTime, CLOUD_NEWER_THAN_DISK);
    }
  });

  it("云端 updateTime 解析失败 → 该 key 失败、不动状态", async () => {
    const entries = fullEntries("2026-09-20T10:00:00.000000");
    entries["faq-login"] = { content: "cloud:faq-login", updateTime: "not-a-date" };
    const stub = makeFetchStub(entries);
    setIntranetFetchForTest(stub.handler);

    const result = await runKnowledgeCloudSyncOnce(makeDeps());

    assert.deepEqual(result.failed, ["faq-login"]);
    assert.equal(result.written.length, KEYS.length - 1);
    const state = await readState();
    assert.equal(Object.keys(state.keys).length, KEYS.length - 1);
    assert.equal(state.keys["faq-login"], undefined);
  });

  it("开关 =0 → start 不建定时器；单轮 skipped:disabled 零请求零写盘", async () => {
    process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED = "0";
    let setIntervalCalls = 0;
    const savedSetInterval = globalThis.setInterval;
    setGlobal("setInterval", () => {
      setIntervalCalls += 1;
      return { unref: () => {} };
    });
    let fetchCalls = 0;
    setIntranetFetchForTest(async () => {
      fetchCalls += 1;
      throw new Error("must not be called");
    });
    try {
      startKnowledgeCloudSync();
      assert.equal(setIntervalCalls, 0, "disabled 时不得创建定时器");

      const result = await runKnowledgeCloudSyncOnce(makeDeps());
      assert.equal(result.skipped, "disabled");
      assert.deepEqual(result.written, []);
      assert.deepEqual(result.failed, []);
      assert.equal(fetchCalls, 0);
      assert.equal(existsSync(skillDir), false);
      assert.equal(existsSync(stateFile), false);
    } finally {
      setGlobal("setInterval", savedSetInterval);
    }
  });

  it("开关还原后 start 正常建定时器（且幂等、stop 清理）", () => {
    process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED = "0";
    let setIntervalCalls = 0;
    let capturedInterval = null;
    let clearIntervalCalls = 0;
    const savedSetInterval = globalThis.setInterval;
    const savedClearInterval = globalThis.clearInterval;
    setGlobal("setInterval", (_fn, ms) => {
      setIntervalCalls += 1;
      capturedInterval = ms;
      return { unref: () => {} };
    });
    setGlobal("clearInterval", () => {
      clearIntervalCalls += 1;
    });
    try {
      startKnowledgeCloudSync();
      assert.equal(setIntervalCalls, 0, "disabled 时不得创建定时器");

      process.env.MOBILEWORK_KNOWLEDGE_SYNC_ENABLED = "1";
      startKnowledgeCloudSync();
      assert.equal(setIntervalCalls, 1, "还原后应创建定时器");
      assert.equal(capturedInterval, KNOWLEDGE_SYNC_INTERVAL_MS);
      startKnowledgeCloudSync();
      assert.equal(setIntervalCalls, 1, "重复 start 幂等");
      stopKnowledgeCloudSync();
      assert.equal(clearIntervalCalls, 1);
    } finally {
      setGlobal("setInterval", savedSetInterval);
      setGlobal("clearInterval", savedClearInterval);
      stopKnowledgeCloudSync();
    }
  });

  it("MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS 覆盖生效，缺省/非法值回落默认", () => {
    assert.equal(knowledgeSyncIntervalMs(), KNOWLEDGE_SYNC_INTERVAL_MS);
    process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS = "123456";
    assert.equal(knowledgeSyncIntervalMs(), 123456);
    process.env.MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS = "0";
    assert.equal(knowledgeSyncIntervalMs(), KNOWLEDGE_SYNC_INTERVAL_MS);
  });

  it("start/stop 定时器幂等", () => {
    startKnowledgeCloudSync();
    startKnowledgeCloudSync();
    stopKnowledgeCloudSync();
    stopKnowledgeCloudSync();
  });
});
