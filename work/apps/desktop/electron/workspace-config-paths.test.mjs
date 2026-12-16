import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createWorkspaceStore } from "./workspace-store.mjs";

async function fixture(t) {
  const base = path.resolve("outputs/workspace-config-tests");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createWorkspaceStore({
    desktopPaths: { userDataDir: root, runtime: { opencodeConfigDir: path.join(root, "shared") } },
    execResult: (ok, message) => ({ ok, message }),
    getRuntimeManager: () => null,
  });
  return { root, store };
}

test("工作区元数据、引擎配置和命令分别落到对应目录，不再创建旧目录", async t => {
  const { root, store } = await fixture(t);
  const workspace = path.join(root, "中文 工作区");
  const metadata = { version: 1, authorizedRoots: [workspace] };
  await store.writeWorkspaceOpenworkConfig(workspace, metadata);
  assert.deepEqual(await store.readWorkspaceOpenworkConfig(workspace), metadata);
  assert.deepEqual(JSON.parse(await readFile(path.join(workspace, ".mobilework/workspace.json"), "utf8")), metadata);
  await store.writeOpencodeConfig("project", workspace, '{"model":"fixture/model"}');
  assert.deepEqual(await store.readOpencodeConfig("project", workspace), {
    path: path.join(workspace, ".mobile-coder/mobile-coder.jsonc"), exists: true, content: '{"model":"fixture/model"}',
  });
  await store.writeCommandFile("workspace", workspace, { name: "summarize", template: "整理内容" });
  assert.deepEqual(await store.listCommandNames("workspace", workspace), ["summarize"]);
  assert.match(await readFile(path.join(workspace, ".mobile-coder/commands/summarize.md"), "utf8"), /整理内容/);
  await assert.rejects(stat(path.join(workspace, ".opencode")), { code: "ENOENT" });
});

test("全局配置与命令随账号切换读取实际配置根，不落到共享旧根", async t => {
  const { root, store } = await fixture(t);
  const previous = process.env.MOBILE_CODER_CONFIG_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_CODER_CONFIG_DIR;
    else process.env.MOBILE_CODER_CONFIG_DIR = previous;
  });
  for (const account of ["account-a", "account-b"]) {
    process.env.MOBILE_CODER_CONFIG_DIR = path.join(root, account, "skills-activated");
    assert.deepEqual(await store.listCommandNames("global"), []);
    assert.equal((await store.readOpencodeConfig("global")).exists, false);
    await store.writeOpencodeConfig("global", undefined, JSON.stringify({ model: account }));
    await store.writeCommandFile("global", undefined, { name: account, template: account });
    assert.equal(JSON.parse((await store.readOpencodeConfig("global")).content).model, account);
    assert.deepEqual(await store.listCommandNames("global"), [account]);
    assert.ok((await store.readOpencodeConfig("global")).path.startsWith(process.env.MOBILE_CODER_CONFIG_DIR + path.sep));
  }
  await assert.rejects(stat(path.join(root, "shared")), { code: "ENOENT" });
});
