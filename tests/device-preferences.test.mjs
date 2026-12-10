import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { devicePreferences } from "../packages/multica-host/device-preferences.js";

async function profile(t) {
  const dir = await mkdtemp(join(tmpdir(), "mw-device-prefs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: devicePreferences(dir) };
}

test("同时保存同一设备版本只有一个写入成功，重新打开可读回胜出的偏好", async (t) => {
  const { dir, store } = await profile(t);
  const initial = await store.read();
  const results = await Promise.allSettled([
    store.save({ ...initial, theme: "dark" }),
    store.save({ ...initial, chatSize: 18 }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const conflict = results.find((r) => r.status === "rejected");
  assert.equal(conflict.reason.status, 409);
  const persisted = await devicePreferences(dir).read();
  const saved = results.find((r) => r.status === "fulfilled").value;
  assert.deepEqual(persisted, saved);
  assert.equal(persisted.version, initial.version + 1);
});

test("设备拒绝同名模型及非法字号，失败保留版本，其他设备的模型清单独立", async (t) => {
  const { store } = await profile(t);
  const other = await profile(t);
  const initial = await store.read();
  const saved = await store.save({ ...initial, models: ["供应商 Test"] });
  await assert.rejects(
    store.save({ ...saved, models: ["供应商 Test", "供应商 TEST"] }),
    { status: 422 },
  );
  await assert.rejects(store.save({ ...saved, chatSize: 90 }), { status: 422 });
  assert.deepEqual(await store.read(), saved);
  assert.deepEqual((await other.store.read()).models, []);
  const removed = await store.save({ ...saved, models: [] });
  assert.deepEqual(removed.models, []);
  assert.equal(removed.version, saved.version + 1);
});


test("新设备和旧默认配置自动启动，主动关闭后持久保留", async (t) => {
  const {dir,store}=await profile(t);
  assert.equal((await store.read()).daemonAutoStart,true);
  await writeFile(join(dir,"device-preferences.json"),JSON.stringify({version:3,theme:"dark",daemonAutoStart:false}));
  const migrated=await store.read();
  assert.equal(migrated.daemonAutoStart,true);
  assert.equal(migrated.theme,"light");
  await store.save({...migrated,daemonAutoStart:false});
  assert.equal((await devicePreferences(dir).read()).daemonAutoStart,false);
});

test("新消息提示音默认开启，可关闭并持久保存", async (t) => {
  const { dir, store } = await profile(t);
  assert.equal((await store.read()).messageSound, true);
  await writeFile(
    join(dir, "device-preferences.json"),
    JSON.stringify({ version: 2, theme: "light" }),
  );
  const migrated = await store.read();
  assert.equal(migrated.messageSound, true);
  const saved = await store.save({ ...migrated, messageSound: false });
  assert.equal(saved.messageSound, false);
  assert.equal((await devicePreferences(dir).read()).messageSound, false);
});

test("长回复折叠高度与输入字数上限有默认值，非法选项被拒绝", async (t) => {
  const { dir, store } = await profile(t);
  const initial = await store.read();
  assert.equal(initial.answerPreviewHeight, 600);
  assert.equal(initial.composerMaxChars, 16000);
  await writeFile(
    join(dir, "device-preferences.json"),
    JSON.stringify({ version: 4, theme: "light" }),
  );
  const migrated = await store.read();
  assert.equal(migrated.answerPreviewHeight, 600);
  assert.equal(migrated.composerMaxChars, 16000);
  const saved = await store.save({
    ...migrated,
    answerPreviewHeight: 900,
    composerMaxChars: 32000,
  });
  assert.equal(saved.answerPreviewHeight, 900);
  assert.equal(saved.composerMaxChars, 32000);
  await assert.rejects(
    store.save({ ...saved, answerPreviewHeight: 120 }),
    { status: 422 },
  );
  await assert.rejects(store.save({ ...saved, composerMaxChars: 100 }), {
    status: 422,
  });
  assert.deepEqual(await devicePreferences(dir).read(), saved);
});

test("模型目录与守护进程自动维护可持久保存，非法目录被拒绝", async (t) => {
  const { store } = await profile(t);
  const initial = await store.read();
  assert.deepEqual(initial.modelCatalog, { providers: [], models: [] });
  assert.equal(initial.daemonAutoMaintain, true);
  const catalog = {
    providers: [
      {
        id: "prov-1",
        name: "OpenAI",
        kind: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test",
      },
    ],
    models: [
      {
        id: "mdl-1",
        name: "GPT-4o",
        providerId: "prov-1",
        modelId: "gpt-4o",
        enabled: true,
      },
    ],
  };
  const saved = await store.save({
    ...initial,
    modelCatalog: catalog,
    models: ["GPT-4o"],
    daemonAutoMaintain: false,
  });
  assert.deepEqual(saved.modelCatalog, catalog);
  assert.equal(saved.daemonAutoMaintain, false);
  assert.deepEqual((await store.read()).modelCatalog, catalog);
  await assert.rejects(
    store.save({
      ...saved,
      modelCatalog: {
        providers: catalog.providers,
        models: [
          ...catalog.models,
          {
            id: "mdl-2",
            name: "Dup",
            providerId: "missing",
            modelId: "x",
            enabled: true,
          },
        ],
      },
    }),
    { status: 422 },
  );
  assert.deepEqual((await store.read()).modelCatalog, catalog);
});
