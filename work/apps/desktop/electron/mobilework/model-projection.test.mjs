import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MOBILEWORK_MODEL_ERROR_DEFINITIONS } from "@openwork/types/model-errors";

import {
  adoptableUserModel,
  applyModelProjectionTransaction,
  cleanupLegacyWorkspaceProviders,
  computeModelsRevision,
  digestValue,
  findProxyPortDriftOrphans,
  modelLedgerPath,
  purgeProxyPortDriftOrphans,
  parseProviderSection,
  parseProviderSectionResult,
  readModelLedger,
  reconcileModelProjection,
  renameProviderCollision,
  upsertModelProjection,
  upsertModelProjections,
  writeFileAtomic,
} from "./model-projection.mjs";

const OPENAI_NPM = "@ai-sdk/openai-compatible";

function bearerEntry(name, baseURL, apiKey, modelId, modelName) {
  return {
    npm: OPENAI_NPM,
    name,
    options: { baseURL, apiKey },
    models: { [modelId]: { name: modelName ?? modelId } },
  };
}

async function withFixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-model-projection-"));
  try {
    return await run({ root, providersPath: path.join(root, "config", "providers.jsonc") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 内置 auto 投影的形状；端口是签名代理每次启动才确定的运行时派生值。 */
function autoProxyEntry(port) {
  return bearerEntry("智能推荐", `http://127.0.0.1:${port}/p/mw-auto`, "proxy", "auto", "自动");
}

/** 给条目的每个 model 挂上 limit；limit 随本应用版本变化，是另一类派生值。 */
function withModelLimits(entry, limit) {
  return {
    ...entry,
    models: Object.fromEntries(
      Object.entries(entry.models).map(([id, model]) => [id, { ...model, limit }]),
    ),
  };
}

/** dsv4 声明窗口降到 125k 之后的 limit(真实窗口 132k,见 MODEL_CONTEXT_LIMITS 注释)。 */
const CURRENT_LIMIT = { context: 125_000, input: 120_000, output: 32_000 };
/** 修正之前走 65536 兜底时的 limit —— 存量僵尸带的就是这一份。 */
const STALE_LIMIT = { context: 65_536, input: 65_536, output: 8192 };

async function seedLedger(providersPath, entries) {
  await writeFileAtomic(
    modelLedgerPath(providersPath),
    `${JSON.stringify({ version: 1, revision: "", entries }, null, 2)}\n`,
  );
}

async function seedProviders(providersPath, provider) {
  await writeFileAtomic(
    providersPath,
    `${JSON.stringify({ $schema: "https://opencode.ai/config.json", provider }, null, 2)}\n`,
  );
}

function desiredOf(entries) {
  return new Map(entries.map(([id, entry, source = "user"]) => [id, { entry, source }]));
}

describe("writeFileAtomic", () => {
  it("模型配置及其临时文件以 0600 落盘", () => withFixture(async ({ providersPath }) => {
    await writeFileAtomic(providersPath, "{}\n");
    if (process.platform !== "win32") assert.equal((await stat(providersPath)).mode & 0o777, 0o600);
  }));
});

describe("parseProviderSectionResult", () => {
  it("reports JSONC parser errors and duplicate keys instead of returning a partial provider map", () => {
    const malformed = parseProviderSectionResult('{"provider":{"kept":{}');
    assert.equal(malformed.ok, false);
    assert.equal(malformed.reason, "malformed");
    assert.match(malformed.error, /providers\.jsonc 解析失败/);

    const duplicate = parseProviderSectionResult(
      '{"provider":{"same":{"name":"first"},"same":{"name":"second"}}}',
    );
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.reason, "duplicate-keys");
  });

  it("keeps projection transactions fail-closed when providers.jsonc is malformed", () =>
    withFixture(async ({ providersPath }) => {
      const malformed = '{"provider":{"foreign":{"name":"keep-me"}';
      await writeFileAtomic(providersPath, malformed);

      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["candidate", bearerEntry("X", "http://x.test", "sk-x", "m")]]),
        revision: "r1",
      });

      assert.equal(result.ok, false);
      assert.match(result.error, /providers\.jsonc 解析失败/);
      assert.equal(result.errorId, "modelConfigReadbackFailed");
      assert.equal(
        result.errorCode,
        MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigReadbackFailed.code,
      );
      assert.equal(await readFile(providersPath, "utf8"), malformed);
      assert.equal(existsSync(modelLedgerPath(providersPath)), false);
    }));
});

describe("renameProviderCollision", () => {
  it("moves the complete provider entry while preserving neighbors and top-level config", () =>
    withFixture(async ({ providersPath }) => {
      const source = {
        npm: "custom-provider-package",
        name: "User Auto",
        options: {
          baseURL: "https://user.example.test/v1",
          headers: { "x-tenant": "tenant-a" },
        },
        models: {
          alpha: { name: "Alpha", options: { reasoning: true } },
        },
        custom: { retries: [1, 2, 3] },
      };
      const neighbor = bearerEntry("Neighbor", "https://neighbor.test/v1", "sk-n", "n");
      await writeFileAtomic(providersPath, `${JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: { "mw-auto": source, neighbor },
        agent: { ask: { mode: "primary" } },
      }, null, 2)}\n`);

      const result = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
        reservedIds: ["mw-auto-user"],
      });

      assert.deepEqual(result, {
        ok: true,
        changed: true,
        renamed: { from: "mw-auto", to: "mw-auto-user-2" },
      });
      const raw = await readFile(providersPath, "utf8");
      const providers = parseProviderSection(raw);
      assert.equal("mw-auto" in providers, false);
      assert.deepEqual(providers["mw-auto-user-2"], source);
      assert.deepEqual(providers.neighbor, neighbor);
      assert.match(raw, /"agent"/);
    }));

  it("allocates a unique suffix and is idempotent on a second run", () =>
    withFixture(async ({ providersPath }) => {
      const source = bearerEntry("User", "https://user.test/v1", "sk-u", "u");
      await seedProviders(providersPath, {
        "mw-auto": source,
        "mw-auto-user": bearerEntry("One", "https://one.test/v1", "sk-1", "one"),
        "mw-auto-user-2": bearerEntry("Two", "https://two.test/v1", "sk-2", "two"),
      });

      const first = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
      });
      assert.deepEqual(first.renamed, { from: "mw-auto", to: "mw-auto-user-3" });
      const afterFirst = await readFile(providersPath, "utf8");

      const second = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
      });
      assert.equal(second.ok, true);
      assert.equal(second.changed, false);
      assert.equal(second.renamed, null);
      assert.equal(await readFile(providersPath, "utf8"), afterFirst);
    }));

  it("leaves expected, malformed, and duplicate-key sources byte-for-byte unchanged", () =>
    withFixture(async ({ root, providersPath }) => {
      const expected = bearerEntry("Auto", "http://127.0.0.1:1234/p/mw-auto", "proxy", "auto");
      await seedProviders(providersPath, { "mw-auto": expected });
      const expectedText = await readFile(providersPath, "utf8");
      const expectedResult = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
        expectedEntry: expected,
      });
      assert.equal(expectedResult.changed, false);
      assert.equal(expectedResult.reason, "expected-entry");
      assert.equal(await readFile(providersPath, "utf8"), expectedText);

      const malformedPath = path.join(root, "malformed.jsonc");
      const malformed = '{"provider":{"mw-auto":{"name":"user"}}';
      await writeFileAtomic(malformedPath, malformed);
      const malformedResult = await renameProviderCollision({
        configPath: malformedPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
      });
      assert.equal(malformedResult.ok, false);
      assert.equal(await readFile(malformedPath, "utf8"), malformed);

      const duplicatePath = path.join(root, "duplicate.jsonc");
      const duplicate = '{"provider":{"mw-auto":{"name":"first"},"mw-auto":{"name":"last"}}}';
      await writeFileAtomic(duplicatePath, duplicate);
      const duplicateResult = await renameProviderCollision({
        configPath: duplicatePath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
      });
      assert.equal(duplicateResult.ok, false);
      assert.equal(duplicateResult.reason, "duplicate-keys");
      assert.equal(await readFile(duplicatePath, "utf8"), duplicate);
    }));

  // 回归锁：签名代理端口每次启动都可能变，受管条目的内容因此跨启动漂移。
  // 修复前这里会把上一轮自己写的 mw-auto 判成他人抢占并克隆成 mw-auto-user。
  it("台账登记为受管时，即使代理端口漂移也不改名", () =>
    withFixture(async ({ providersPath }) => {
      const previous = autoProxyEntry(58392);
      await seedProviders(providersPath, { "mw-auto": previous });
      await seedLedger(providersPath, {
        "mw-auto": { digest: digestValue(previous), source: "builtin" },
      });
      const before = await readFile(providersPath, "utf8");

      const result = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
        expectedEntry: autoProxyEntry(61708), // 本次启动的新端口
      });

      assert.equal(result.ok, true);
      assert.equal(result.changed, false);
      assert.equal(result.renamed, null);
      assert.equal(result.reason, "managed");
      assert.equal(await readFile(providersPath, "utf8"), before);
      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.equal("mw-auto-user" in providers, false);
    }));

  it("台账无登记且内容不同才改名，且把改名产物登记进台账", () =>
    withFixture(async ({ providersPath }) => {
      const squatter = bearerEntry("用户自建", "https://user.test/v1", "sk-u", "u");
      await seedProviders(providersPath, { "mw-auto": squatter });
      await seedLedger(providersPath, {
        other: { digest: "deadbeef", source: "builtin" },
      });

      const result = await renameProviderCollision({
        configPath: providersPath,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
        expectedEntry: autoProxyEntry(61708),
      });

      assert.deepEqual(result.renamed, { from: "mw-auto", to: "mw-auto-user" });
      const ledger = await readModelLedger(providersPath);
      assert.deepEqual(ledger.entries["mw-auto-user"], {
        digest: digestValue(squatter),
        source: "user",
      });
      assert.deepEqual(ledger.entries.other, { digest: "deadbeef", source: "builtin" });
    }));

  it("工作区配置侧无台账：行为不变，且不会凭空造出一份台账", () =>
    withFixture(async ({ root }) => {
      const workspaceConfig = path.join(root, "workspace", ".opencode", "opencode.jsonc");
      const squatter = bearerEntry("用户自建", "https://user.test/v1", "sk-u", "u");
      await seedProviders(workspaceConfig, { "mw-auto": squatter });

      const result = await renameProviderCollision({
        configPath: workspaceConfig,
        id: "mw-auto",
        targetPrefix: "mw-auto-user",
        expectedEntry: autoProxyEntry(61708),
      });

      assert.deepEqual(result.renamed, { from: "mw-auto", to: "mw-auto-user" });
      assert.equal(existsSync(modelLedgerPath(workspaceConfig)), false);
    }));
});

describe("proxy-port-drift 僵尸投影清理", () => {
  it("识别并删除端口漂移克隆体，保留受保护与形状不符的条目", () =>
    withFixture(async ({ providersPath }) => {
      const current = autoProxyEntry(62164);
      const userOwned = bearerEntry("我的模型", "http://127.0.0.1:58392/p/mw-auto", "proxy", "auto", "自动");
      await seedProviders(providersPath, {
        "mw-auto": current,
        "mw-auto-user": autoProxyEntry(58392), // 漂移克隆体：仅端口不同
        "mw-auto-user-2": autoProxyEntry(61708), // 同上
        "mw-auto-user-3": userOwned, // models.json 里的真实用户模型 → 保留
        "mw-auto-user-4": bearerEntry("智能推荐", "https://remote.test/v1", "proxy", "auto", "自动"), // 非代理形状 → 保留
        neighbor: bearerEntry("Neighbor", "https://neighbor.test/v1", "sk-n", "n"),
      });
      await seedLedger(providersPath, {
        "mw-auto": { digest: digestValue(current), source: "builtin" },
        "mw-auto-user-3": { digest: digestValue(userOwned), source: "user" },
      });

      const result = await purgeProxyPortDriftOrphans({
        providersPath,
        expectedEntry: current,
        targetPrefix: "mw-auto-user",
        protectedIds: ["mw-auto-user-3"],
      });

      assert.deepEqual(result.removed.sort(), ["mw-auto-user", "mw-auto-user-2"]);
      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(Object.keys(providers).sort(), [
        "mw-auto",
        "mw-auto-user-3",
        "mw-auto-user-4",
        "neighbor",
      ]);
    }));

  it("台账已登记的同名条目不被当成孤儿删除", () => {
    const orphans = findProxyPortDriftOrphans({
      providers: { "mw-auto-user": autoProxyEntry(58392) },
      ledger: { entries: { "mw-auto-user": { digest: "whatever", source: "user" } } },
      expectedEntry: autoProxyEntry(62164),
      targetPrefix: "mw-auto-user",
    });
    assert.deepEqual(orphans, []);
  });

  it("跨版本 limit 漂移不影响归属判定：带旧 limit 的克隆体照样被识别", () => {
    const orphans = findProxyPortDriftOrphans({
      providers: {
        "mw-auto-user": withModelLimits(autoProxyEntry(58392), STALE_LIMIT),
        "mw-auto-user-2": autoProxyEntry(61708), // 更早的版本：还没有 limit 字段
      },
      ledger: { entries: {} },
      expectedEntry: withModelLimits(autoProxyEntry(62164), CURRENT_LIMIT),
      targetPrefix: "mw-auto-user",
    });
    assert.deepEqual(orphans.sort(), ["mw-auto-user", "mw-auto-user-2"]);
  });

  it("limit 与端口之外还有差异即判为他人所有，不删", () => {
    const orphans = findProxyPortDriftOrphans({
      providers: {
        "mw-auto-user": withModelLimits(
          bearerEntry("我的自建", "http://127.0.0.1:58392/p/mw-auto", "proxy", "auto", "自动"),
          STALE_LIMIT,
        ),
      },
      ledger: { entries: {} },
      expectedEntry: withModelLimits(autoProxyEntry(62164), CURRENT_LIMIT),
      targetPrefix: "mw-auto-user",
    });
    assert.deepEqual(orphans, []);
  });

  it("无命中时不写盘（幂等）", () =>
    withFixture(async ({ providersPath }) => {
      const current = autoProxyEntry(62164);
      await seedProviders(providersPath, { "mw-auto": current });
      const before = await readFile(providersPath, "utf8");

      const result = await purgeProxyPortDriftOrphans({
        providersPath,
        expectedEntry: current,
        targetPrefix: "mw-auto-user",
      });

      assert.deepEqual(result.removed, []);
      assert.equal(await readFile(providersPath, "utf8"), before);
    }));
});

describe("computeModelsRevision", () => {
  it("与字段书写顺序、数组顺序无关", () => {
    const a = computeModelsRevision([
      { id: "b", name: "B", baseUrl: "u2", apiKey: "k2", modelId: "m2", enabled: true },
      { id: "a", name: "A", baseUrl: "u1", apiKey: "k1", modelId: "m1", enabled: true },
    ]);
    const b = computeModelsRevision([
      { enabled: true, modelId: "m1", apiKey: "k1", baseUrl: "u1", name: "A", id: "a" },
      { enabled: true, modelId: "m2", apiKey: "k2", baseUrl: "u2", name: "B", id: "b" },
    ]);
    assert.equal(a, b);
  });

  it("凭据变化会改变 revision", () => {
    const before = computeModelsRevision([{ id: "a", apiKey: "k1" }]);
    const after = computeModelsRevision([{ id: "a", apiKey: "k2" }]);
    assert.notEqual(before, after);
  });

  it("输入/输出 token limit 变化会改变 revision", () => {
    const before = computeModelsRevision([{ id: "a", limit: { input: 65_536, output: 8_192 } }]);
    const after = computeModelsRevision([{ id: "a", limit: { input: 131_072, output: 16_384 } }]);
    assert.notEqual(before, after);
  });
});

describe("adoptableUserModel", () => {
  it("还原 bearer provider，并重建「供应商 · 模型」名", () => {
    const adopted = adoptableUserModel(
      "----deepseek-v4-flash",
      bearerEntry("自定义", "https://www.dmxapi.cn/v1", "sk-real", "deepseek-v4-flash"),
    );
    assert.deepEqual(adopted, {
      id: "----deepseek-v4-flash",
      name: "自定义 · deepseek-v4-flash",
      baseUrl: "https://www.dmxapi.cn/v1",
      apiKey: "sk-real",
      modelId: "deepseek-v4-flash",
      enabled: true,
      auth: { type: "bearer" },
      builtin: false,
    });
  });

  it("拒绝签名代理条目 —— 真实凭据不在 providers.jsonc 里", () => {
    const entry = bearerEntry("聚智", "http://127.0.0.1:56821/p/juzhi-glm5", "proxy", "glm-5");
    assert.equal(adoptableUserModel("juzhi-glm5", entry), null);
  });

  it("收养 provider 时保留可用的输入/输出 token limit", () => {
    const entry = bearerEntry("Custom", "https://x.test/v1", "sk-x", "model-x");
    entry.models["model-x"].limit = { context: 131_072, input: 131_072, output: 16_384 };
    assert.deepEqual(adoptableUserModel("custom-x", entry)?.limit, {
      input: 131_072,
      output: 16_384,
    });
  });

  it("收养 provider 时还原图片输入声明（modalities.input 含 image）", () => {
    const vision = bearerEntry("Custom", "https://x.test/v1", "sk-x", "model-x");
    vision.models["model-x"].modalities = { input: ["text", "image"] };
    assert.equal(adoptableUserModel("custom-x", vision)?.inputModality, "image");

    const textOnly = bearerEntry("Custom", "https://x.test/v1", "sk-x", "model-y");
    textOnly.models["model-y"].modalities = { input: ["text"] };
    assert.equal(adoptableUserModel("custom-y", textOnly)?.inputModality, undefined);
  });

  it("拒绝多模型 provider 与非 openai-compatible 适配器", () => {
    const multi = {
      npm: OPENAI_NPM,
      name: "X",
      options: { baseURL: "u", apiKey: "k" },
      models: { a: {}, b: {} },
    };
    assert.equal(adoptableUserModel("multi", multi), null);
    assert.equal(
      adoptableUserModel("other", { ...bearerEntry("X", "u", "k", "m"), npm: "@ai-sdk/anthropic" }),
      null,
    );
  });
});

describe("reconcileModelProjection", () => {
  it("把 providers.jsonc 独有的 provider 报为可收养孤儿", () =>
    withFixture(async ({ providersPath }) => {
      await seedProviders(providersPath, {
        "----deepseek-v4-flash": bearerEntry("自定义", "https://dmx.test/v1", "sk-x", "deepseek-v4-flash"),
      });
      const report = await reconcileModelProjection({
        providersPath,
        knownIds: [],
        builtinIds: [],
        retiredIds: [],
      });
      assert.equal(report.orphans.length, 1);
      assert.equal(report.orphans[0].id, "----deepseek-v4-flash");
      assert.deepEqual(report.unrecoverable, []);
    }));

  it("绝不收养内置 id —— 否则内置模型会被复制成「我的模型」", () =>
    withFixture(async ({ providersPath }) => {
      await seedProviders(providersPath, {
        "moma-glm-5": bearerEntry("MoMA", "http://moma.test/v3", "sk-k", "jiutian/glm-5"),
      });
      const report = await reconcileModelProjection({
        providersPath,
        knownIds: [],
        builtinIds: ["moma-glm-5"],
        retiredIds: [],
      });
      assert.deepEqual(report.orphans, []);
      assert.deepEqual(report.unrecoverable, []);
    }));

  it("把不可还原的孤儿单独报出，而不是悄悄丢掉", () =>
    withFixture(async ({ providersPath }) => {
      await seedProviders(providersPath, {
        "juzhi-x": bearerEntry("聚智", "http://127.0.0.1:1/p/juzhi-x", "proxy", "glm-5"),
      });
      const report = await reconcileModelProjection({ providersPath, knownIds: [], builtinIds: [], retiredIds: [] });
      assert.deepEqual(report.orphans, []);
      assert.deepEqual(report.unrecoverable, ["juzhi-x"]);
    }));

  it("报出受管却被外部修改的条目", () =>
    withFixture(async ({ providersPath }) => {
      const entry = bearerEntry("X", "http://x.test", "sk-1", "m1");
      await seedProviders(providersPath, { x: entry });
      await writeFileAtomic(
        modelLedgerPath(providersPath),
        JSON.stringify({ version: 1, revision: "r1", entries: { x: { digest: digestValue(entry), source: "user" } } }),
      );
      await seedProviders(providersPath, { x: bearerEntry("X", "http://x.test", "sk-TAMPERED", "m1") });
      const report = await reconcileModelProjection({ providersPath, knownIds: ["x"], builtinIds: [], retiredIds: [] });
      assert.deepEqual(report.modified, ["x"]);
    }));
});

describe("applyModelProjectionTransaction", () => {
  it("读取 providers.jsonc 失败时返回稳定的配置读取错误码", () =>
    withFixture(async ({ providersPath }) => {
      await mkdir(providersPath, { recursive: true });
      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([]),
        revision: "r1",
      });
      assert.equal(result.ok, false);
      assert.equal(result.errorId, "modelConfigReadbackFailed");
      assert.equal(
        result.errorCode,
        MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigReadbackFailed.code,
      );
      assert.equal(result.causeCode, "provider-projection-read-failed");
    }));

  it("写入 provider 并登记台账", () =>
    withFixture(async ({ providersPath }) => {
      const entry = bearerEntry("X", "http://x.test", "sk-1", "m1");
      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", entry]]),
        revision: "r1",
      });
      assert.equal(result.ok, true);
      assert.equal(result.changed, true);
      assert.deepEqual(result.applied, ["x"]);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(providers.x, entry);

      const ledger = await readModelLedger(providersPath);
      assert.equal(ledger.revision, "r1");
      assert.equal(ledger.entries.x.digest, digestValue(entry));
    }));

  it("投影内容没有变化时返回 changed=false", () =>
    withFixture(async ({ providersPath }) => {
      const entry = bearerEntry("X", "http://x.test", "sk-1", "m1");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", entry]]),
        revision: "r1",
      });

      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", entry]]),
        revision: "r1",
      });

      assert.equal(result.ok, true);
      assert.equal(result.changed, false);
      assert.deepEqual(result.removed, []);
    }));

  it("源里删掉的模型会真正从 providers.jsonc 移除", () =>
    withFixture(async ({ providersPath }) => {
      const a = bearerEntry("A", "http://a.test", "sk-a", "ma");
      const b = bearerEntry("B", "http://b.test", "sk-b", "mb");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", a], ["b", b]]),
        revision: "r1",
      });

      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", a]]),
        revision: "r2",
      });
      assert.equal(result.ok, true);
      assert.equal(result.changed, true);
      assert.deepEqual(result.removed, ["b"]);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.ok("a" in providers);
      assert.ok(!("b" in providers), "删除的模型不应滞留在 providers.jsonc");
      const ledger = await readModelLedger(providersPath);
      assert.ok(!("b" in ledger.entries));
    }));

  it("首次运行：磁盘内容与期望一致的未登记条目直接认领，不报冲突", () =>
    withFixture(async ({ providersPath }) => {
      const entry = bearerEntry("X", "http://x.test", "sk-1", "m1");
      await seedProviders(providersPath, { x: entry }); // 台账尚不存在
      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", entry]]),
        revision: "r1",
      });
      assert.equal(result.ok, true, result.error);
      const ledger = await readModelLedger(providersPath);
      assert.equal(ledger.entries.x.digest, digestValue(entry));
    }));

  it("未登记且内容不同 → 冲突，且不改动任何文件", () =>
    withFixture(async ({ providersPath }) => {
      const foreign = bearerEntry("Foreign", "http://foreign.test", "sk-f", "mf");
      await seedProviders(providersPath, { x: foreign });
      const before = await readFile(providersPath, "utf8");

      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", bearerEntry("X", "http://x.test", "sk-1", "m1")]]),
        revision: "r1",
      });
      assert.equal(result.ok, false);
      assert.deepEqual(result.conflicts, ["x"]);
      assert.equal(result.errorId, "modelConfigReadbackFailed");
      assert.equal(await readFile(providersPath, "utf8"), before, "冲突时不得改动 providers.jsonc");
      assert.ok(!existsSync(modelLedgerPath(providersPath)), "冲突时不得写台账");
    }));

  it("受管条目被外部修改 → 拒绝覆盖", () =>
    withFixture(async ({ providersPath }) => {
      const entry = bearerEntry("X", "http://x.test", "sk-1", "m1");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", entry]]),
        revision: "r1",
      });
      await seedProviders(providersPath, { x: bearerEntry("X", "http://x.test", "sk-TAMPERED", "m1") });

      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", bearerEntry("X", "http://x.test", "sk-2", "m1")]]),
        revision: "r2",
      });
      assert.equal(result.ok, false);
      assert.deepEqual(result.externallyModified, ["x"]);
      assert.equal(result.errorId, "modelConfigReadbackFailed");
    }));

  it("retain 的条目既不改写也不删除，且台账原样承接", () =>
    withFixture(async ({ providersPath }) => {
      const a = bearerEntry("A", "http://a.test", "sk-a", "ma");
      const b = bearerEntry("B", "http://b.test", "sk-b", "mb");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", a], ["b", b]]),
        revision: "r1",
      });

      // b 这次构建不出投影（例如签名代理未就绪）→ retain
      const result = await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", a]]),
        retain: new Set(["b"]),
        revision: "r2",
      });
      assert.equal(result.ok, true);
      assert.deepEqual(result.removed, []);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(providers.b, b, "retain 的 provider 必须原样保留");
      const ledger = await readModelLedger(providersPath);
      assert.equal(ledger.entries.b.digest, digestValue(b), "retain 的台账必须承接");
    }));

  it("保留 providers.jsonc 中的非 provider 字段（如 $schema）", () =>
    withFixture(async ({ providersPath }) => {
      await seedProviders(providersPath, {});
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["x", bearerEntry("X", "http://x.test", "sk-1", "m1")]]),
        revision: "r1",
      });
      const parsed = JSON.parse(await readFile(providersPath, "utf8"));
      assert.equal(parsed.$schema, "https://opencode.ai/config.json");
    }));
});

describe("upsertModelProjection", () => {
  it("只增改单条，不删除其它受管条目", () =>
    withFixture(async ({ providersPath }) => {
      const a = bearerEntry("A", "http://a.test", "sk-a", "ma");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", a]]),
        revision: "r1",
      });

      const b = bearerEntry("B", "http://b.test", "sk-b", "mb");
      const result = await upsertModelProjection({ providersPath, id: "b", entry: b });
      assert.equal(result.ok, true, result.error);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(providers.a, a, "单条注册不得删除既有条目");
      assert.deepEqual(providers.b, b);

      // 两条都必须在台账里，否则整份投影会把它们当「未登记」。
      const ledger = await readModelLedger(providersPath);
      assert.equal(ledger.entries.a.digest, digestValue(a));
      assert.equal(ledger.entries.b.digest, digestValue(b));
    }));
});

describe("upsertModelProjections", () => {
  it("一次事务写入多条，并保留既有受管条目", () =>
    withFixture(async ({ providersPath }) => {
      const existing = bearerEntry("A", "http://a.test", "sk-a", "ma");
      await applyModelProjectionTransaction({
        providersPath,
        desired: desiredOf([["a", existing]]),
        revision: "r1",
      });

      const b = bearerEntry("B", "http://b.test", "sk-b", "mb");
      const c = bearerEntry("C", "http://c.test", "sk-c", "mc");
      const result = await upsertModelProjections({
        providersPath,
        entries: [{ id: "b", entry: b }, { id: "c", entry: c }],
        source: "builtin",
      });
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(result.applied.sort(), ["b", "c"]);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(providers.a, existing, "批量注册不得删除既有条目");
      assert.deepEqual(providers.b, b);
      assert.deepEqual(providers.c, c);

      const ledger = await readModelLedger(providersPath);
      assert.equal(ledger.entries.a.source, "user");
      assert.equal(ledger.entries.b.source, "builtin");
      assert.equal(ledger.entries.c.source, "builtin");
    }));

  // 回归护栏：启动重投影曾经逐条 upsert，N 个内置模型 = N 次「读台账 → 全量读改写
  // → 换 revision」，中间任何一次都可能与设置页保存交错。合并成一次事务后，全部条目
  // 共用一次 plan —— 这里用 applied 一次返回全集来锁住这个语义（逐条实现下每次调用
  // 的 applied 只会有一个 id）。
  it("一次调用即写入全部条目，不需要逐条重试", () =>
    withFixture(async ({ providersPath }) => {
      const entries = ["m1", "m2", "m3", "m4"].map((id) => ({
        id,
        entry: bearerEntry(id.toUpperCase(), `http://${id}.test`, `sk-${id}`, id),
      }));

      const result = await upsertModelProjections({ providersPath, entries, source: "builtin" });
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(result.applied.sort(), ["m1", "m2", "m3", "m4"]);

      const providers = parseProviderSection(await readFile(providersPath, "utf8"));
      assert.deepEqual(Object.keys(providers).sort(), ["m1", "m2", "m3", "m4"]);
      const ledger = await readModelLedger(providersPath);
      assert.deepEqual(Object.keys(ledger.entries).sort(), ["m1", "m2", "m3", "m4"]);
    }));
});

describe("writeFileAtomic", () => {
  it("不留下临时文件", () =>
    withFixture(async ({ root }) => {
      const file = path.join(root, "nested", "models.json");
      await writeFileAtomic(file, "{}\n");
      assert.equal(await readFile(file, "utf8"), "{}\n");
      const { readdir } = await import("node:fs/promises");
      const entries = await readdir(path.dirname(file));
      assert.deepEqual(entries, ["models.json"]);
    }));
});

describe("readModelLedger", () => {
  it("台账损坏时退回空台账，而不是让模型设置整个不可用", () =>
    withFixture(async ({ providersPath }) => {
      await writeFileAtomic(modelLedgerPath(providersPath), "{ not json");
      const ledger = await readModelLedger(providersPath);
      assert.deepEqual(ledger, { version: 1, revision: "", entries: {} });
    }));
});

describe("cleanupLegacyWorkspaceProviders", () => {
  it("removes the top-level provider block when it contains only legacy built-ins", () =>
    withFixture(async ({ root }) => {
      const configPath = path.join(root, ".opencode", "opencode.jsonc");
      await writeFileAtomic(configPath, JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "moma-jiutian-lan-35b": bearerEntry(
            "MoMA",
            "http://moma.hq.cmcc/largemodel/moma/api/v3",
            "sk-old",
            "jiutian/jiutian-lan-35b",
          ),
          "juzhi-glm5": bearerEntry(
            "聚智",
            "http://127.0.0.1:50436/p/juzhi-glm5",
            "proxy",
            "glm-5_sort20260611163611771",
          ),
        },
        agent: { ask: { mode: "primary" } },
        mcp: { context7: { type: "remote" } },
      }, null, 2));

      const result = await cleanupLegacyWorkspaceProviders({
        configPath,
        legacyProviderIds: new Set(["moma-jiutian-lan-35b", "juzhi-glm5"]),
      });

      assert.equal(result.ok, true);
      assert.equal(result.removedProviderBlock, true);
      const config = JSON.parse(await readFile(configPath, "utf8"));
      assert.equal(config.provider, undefined);
      assert.deepEqual(config.agent, { ask: { mode: "primary" } });
      assert.deepEqual(config.mcp, { context7: { type: "remote" } });

      const second = await cleanupLegacyWorkspaceProviders({
        configPath,
        legacyProviderIds: new Set(["moma-jiutian-lan-35b", "juzhi-glm5"]),
      });
      assert.equal(second.ok, true);
      assert.equal(second.changed, false);
    }));

  it("removes legacy entries but preserves user providers", () =>
    withFixture(async ({ root }) => {
      const configPath = path.join(root, ".opencode", "opencode.jsonc");
      const custom = bearerEntry("Custom", "https://custom.test/v1", "sk-user", "custom-model");
      await writeFileAtomic(configPath, JSON.stringify({
        provider: {
          "moma-glm-5.1": bearerEntry(
            "MoMA",
            "http://moma.hq.cmcc/largemodel/moma/api/v3",
            "sk-old",
            "jiutian/glm-5.1",
          ),
          custom,
        },
        skills: { paths: ["./project-skills"] },
      }, null, 2));

      const result = await cleanupLegacyWorkspaceProviders({
        configPath,
        legacyProviderIds: new Set(["moma-glm-5.1"]),
      });

      assert.equal(result.ok, true);
      assert.equal(result.removedProviderBlock, false);
      const config = JSON.parse(await readFile(configPath, "utf8"));
      assert.deepEqual(config.provider, { custom });
      assert.deepEqual(config.skills, { paths: ["./project-skills"] });
    }));

  it("leaves malformed and duplicate-key configs byte-for-byte unchanged", () =>
    withFixture(async ({ root }) => {
      const malformedPath = path.join(root, "malformed.jsonc");
      const malformed = '{ "provider": { "moma-glm-5.1": {} }';
      await writeFileAtomic(malformedPath, malformed);
      const malformedResult = await cleanupLegacyWorkspaceProviders({
        configPath: malformedPath,
        legacyProviderIds: new Set(["moma-glm-5.1"]),
      });
      assert.equal(malformedResult.ok, false);
      assert.equal(await readFile(malformedPath, "utf8"), malformed);

      const duplicatePath = path.join(root, "duplicate.jsonc");
      const duplicate = '{ "provider": { "moma-glm-5.1": {} }, "provider": {} }';
      await writeFileAtomic(duplicatePath, duplicate);
      const duplicateResult = await cleanupLegacyWorkspaceProviders({
        configPath: duplicatePath,
        legacyProviderIds: new Set(["moma-glm-5.1"]),
      });
      assert.equal(duplicateResult.ok, false);
      assert.equal(duplicateResult.reason, "duplicate-keys");
      assert.equal(await readFile(duplicatePath, "utf8"), duplicate);
    }));
});
