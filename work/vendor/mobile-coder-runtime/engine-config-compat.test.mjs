import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, unlink, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'jsonc-parser';
import { MOBILE_CODER_PROJECT_DIR_NAME, MOBILEWORK_WORKSPACE_MARKER_FILE } from '../../packages/mobilework-paths/index.mjs';
import { syncGlobalLegacyConfig, workspaceConfigDiscovery } from './engine-config-compat.mjs';

async function fixture(t) {
  const base = path.resolve('outputs/engine-config-compat-tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, 'case-'));
  t.after(async () => { assert(root.startsWith(base + path.sep)); await rm(root, { recursive: true, force: true }); });
  return root;
}
test('全局命令数组替换、损坏源不发布部分配置、源删除后不留残留', async t => {
  const root = await fixture(t);
  const source = path.join(root, 'config.json');
  const override = path.join(root, 'opencode.jsonc');
  const target = path.join(root, 'mobile-coder.json');
  await writeFile(source, JSON.stringify({ permission: { task: 'deny' }, mcp: { a: { command: ['node', 'old.js'] } } }));
  await writeFile(override, JSON.stringify({ mcp: { a: { command: ['bun', 'new.ts'] } } }));
  await syncGlobalLegacyConfig(root);
  const before = await readFile(target, 'utf8');
  assert.deepEqual(parse(before).mcp.a.command, ['bun', 'new.ts']);
  const modified = (await stat(target)).mtimeMs;
  await syncGlobalLegacyConfig(root);
  assert.equal((await stat(target)).mtimeMs, modified);
  await writeFile(source, '{ broken');
  await assert.rejects(syncGlobalLegacyConfig(root), /未应用/);
  assert.equal(await readFile(target, 'utf8'), before);
  await unlink(source); await unlink(override);
  await syncGlobalLegacyConfig(root);
  await assert.rejects(readFile(target), { code: 'ENOENT' });
});
test('非托管文件被投影覆盖不抛错，源消失后用户文件不删除', async t => {
  const root = await fixture(t);
  const target = path.join(root, 'mobile-coder.json');
  await writeFile(target, '{"model":"user/model"}');
  await writeFile(path.join(root, 'opencode.json'), '{"model":"managed/model"}');
  await syncGlobalLegacyConfig(root);
  const projected = await readFile(target, 'utf8');
  assert.match(projected, /^\/\/ MobileWork managed legacy config/);
  assert.equal(parse(projected).model, 'managed/model');
  await unlink(path.join(root, 'opencode.json'));
  await syncGlobalLegacyConfig(root);
  // 覆盖后该文件即托管投影：源消失时按托管残留清理，不留派生文件。
  await assert.rejects(readFile(target), { code: 'ENOENT' });
});
test('符号链接目标跳过投影不抛错', async t => {
  if (process.platform === 'win32') return t.skip('本机创建符号链接需要特权');
  const root = await fixture(t);
  const victim = path.join(root, 'victim.json');
  const target = path.join(root, 'mobile-coder.json');
  await writeFile(victim, '{"model":"victim"}');
  await writeFile(path.join(root, 'config.json'), '{"model":"managed/model"}');
  const { symlink } = await import('node:fs/promises');
  await symlink(victim, target);
  await syncGlobalLegacyConfig(root);
  assert.equal(await readFile(victim, 'utf8'), '{"model":"victim"}');
});
test('工作区标记限制发现边界，旧目录不读，新目录资源从根到子目录加载', async t => {
  const root = await fixture(t), workspace = path.join(root, 'workspace'), child = path.join(workspace, 'child');
  for (const dir of [root, workspace, child]) await mkdir(path.join(dir, MOBILE_CODER_PROJECT_DIR_NAME), { recursive: true });
  await mkdir(path.join(workspace, '.opencode'));
  await writeFile(path.join(workspace, MOBILEWORK_WORKSPACE_MARKER_FILE), '{}');
  await writeFile(path.join(root, 'mobile-coder.json'), '{"model":"outside"}');
  await writeFile(path.join(workspace, 'mobile-coder.json'), '{}');
  await writeFile(path.join(workspace, '.opencode/opencode.jsonc'), '{broken');
  const filesystem = {
    async findUp(target, start, stop) {
      const files = [];
      for (let directory = start;; directory = path.dirname(directory)) {
        const file = path.join(directory, target);
        if (await stat(file).then(() => true, () => false)) files.push(file);
        if (directory === stop || directory === path.dirname(directory)) return files;
      }
    },
    async *up({ targets, start, stop }) {
      for (let directory = start;; directory = path.dirname(directory)) {
        for (const target of targets) {
          const file = path.join(directory, target);
          if (await stat(file).then(() => true, () => false)) yield file;
        }
        if (directory === stop || directory === path.dirname(directory)) return;
      }
    },
  };
  const discovery = workspaceConfigDiscovery(filesystem);
  assert.deepEqual(await discovery.findUp('mobile-coder.json', child, root), [path.join(workspace, 'mobile-coder.json')]);
  const dirs = [];
  for await (const directory of discovery.up({ targets: [MOBILE_CODER_PROJECT_DIR_NAME], start: child, stop: child })) dirs.push(directory);
  assert.deepEqual(dirs, [path.join(workspace, MOBILE_CODER_PROJECT_DIR_NAME), path.join(child, MOBILE_CODER_PROJECT_DIR_NAME)]);
  await writeFile(path.join(child, MOBILEWORK_WORKSPACE_MARKER_FILE), '{}');
  assert.deepEqual(await discovery.findUp('mobile-coder.json', child, root), []);
  await writeFile(path.join(child, '.mobile-coder/mobile-coder.jsonc'), '{broken');
  await assert.rejects(async () => {
    for await (const directory of discovery.up({ targets: [MOBILE_CODER_PROJECT_DIR_NAME], start: child, stop: child })) void directory;
  }, /未应用/);
});
