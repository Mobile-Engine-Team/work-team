import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve, sep } from 'node:path';

for (const git of [true, false]) test(`真实 SDK 的 ${git ? 'Git' : '无 Git'} 子会话读取新配置、资源、相对引用且重载删除生效`, { timeout: 45000 }, t => {
  const runtime = import.meta.dirname;
  const base = resolve(runtime, '../../outputs/engine-config-live-tests');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'case-'));
  t.after(() => { assert(root.startsWith(base + sep)); rmSync(root, { recursive: true, force: true }); });
  const workspace = join(root, 'workspace'), child = join(workspace, 'child'), global = join(root, 'global');
  for (const dir of [join(workspace, '.mobile-coder'), join(child, '.mobile-coder'), global, join(root, 'config/mobile-coder')]) {
    mkdirSync(join(dir, 'node_modules/zod'), { recursive: true });
  }
  mkdirSync(child, { recursive: true });
  if (git) mkdirSync(join(workspace, '.git'));
  writeFileSync(join(workspace, '.mobilework-workspace'), '{}');
  const source = join(workspace, '.mobile-coder/mobile-coder.jsonc');
  writeFileSync(source, JSON.stringify({ agent: { legacy_probe: { mode: 'subagent', prompt: '{file:prompt.txt}' }, priority_probe: { mode: 'subagent', prompt: 'JSONC' }, inheritance_probe: { mode: 'subagent', prompt: 'ROOT' } } }));
  writeFileSync(join(workspace, '.mobile-coder/mobile-coder.json'), JSON.stringify({ agent: { priority_probe: { mode: 'subagent', prompt: 'JSON' } } }));
  writeFileSync(join(child, '.mobile-coder/mobile-coder.jsonc'), JSON.stringify({ agent: { inheritance_probe: { mode: 'subagent', prompt: 'CHILD' } } }));
  writeFileSync(join(workspace, '.mobile-coder/prompt.txt'), 'RELATIVE_PROMPT');
  mkdirSync(join(workspace, '.mobile-coder/agents'));
  writeFileSync(join(workspace, '.mobile-coder/agents/legacy_file.md'), '---\ndescription: 旧专家\nmode: subagent\n---\nLEGACY_AGENT');
  mkdirSync(join(workspace, '.opencode'));
  writeFileSync(join(workspace, '.opencode/opencode.jsonc'), '{broken');
  writeFileSync(join(global, 'config.json'), JSON.stringify({ agent: { global_probe: { mode: 'subagent', prompt: 'GLOBAL' } } }));
  const env = { ...process.env, MOBILEWORK_MC_SDK_COMPAT_CONFIG: '1', MOBILE_CODER_CONFIG_DIR: global,
    MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', MOBILE_CODER_TEST_HOME: join(root, 'home'), MOBILE_CODER_LOG_ROOT: join(root, 'logs'),
    MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: '1', MOBILE_CODER_DISABLE_AUTOUPDATE: '1' };
  delete env.MOBILE_CODER_CONFIG;
  for (const [key, folder] of Object.entries({ XDG_DATA_HOME: 'data', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state' })) env[key] = join(root, folder);
  const code = `
    import assert from 'node:assert/strict';
    import { unlink, writeFile } from 'node:fs/promises';
    const { Filesystem } = await import(${JSON.stringify(join(runtime, 'node_modules/@mobile-coder/engine/src/util/filesystem.ts'))});
    if (!${git}) {
      const originalUp = Filesystem.up.bind(Filesystem);
      Filesystem.up = options => options.targets.includes('.git') ? (async function*(){})() : originalUp(options);
    }
    const { Instance } = await import(${JSON.stringify(join(runtime, 'node_modules/@mobile-coder/engine/src/project/instance.ts'))});
    const { Config } = await import(${JSON.stringify(join(runtime, 'node_modules/@mobile-coder/engine/src/config/config.ts'))});
    await Instance.provide({ directory: ${JSON.stringify(child)}, fn: async () => {
      if (!${git}) assert.equal(Instance.worktree, '/');
      const config = await Config.get();
      assert.equal(config.agent.legacy_probe.prompt,'RELATIVE_PROMPT');
      assert.equal(config.agent.global_probe.prompt,'GLOBAL');
      assert.equal(config.agent.legacy_file.prompt.trim(),'LEGACY_AGENT');
      assert.equal(config.agent.priority_probe.prompt,'JSON');
      assert.equal(config.agent.inheritance_probe.prompt,'CHILD');
    }});
    await unlink(${JSON.stringify(source)});
    await writeFile(${JSON.stringify(join(global, 'config.json'))},'{}');
    await Instance.disposeAll();
    await Instance.provide({ directory: ${JSON.stringify(child)}, fn: async () => {
      if (!${git}) assert.equal(Instance.worktree, '/');
      const config = await Config.get();
      assert.equal(config.agent.legacy_probe,undefined);
      assert.equal(config.agent.global_probe,undefined);
    }});
    console.log('COMPAT_OK'); process.exit(0);
  `;
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || 'bun', ['--preload', join(runtime, 'engine-config-preload.mjs'), '-e', code],
    { cwd: workspace, env, encoding: 'utf8', windowsHide: true, timeout: 40000 });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  assert.match(run.stdout, /COMPAT_OK/);
});
