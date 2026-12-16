import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('真实 SDK 在 Windows/Linux 按公众版与政企版身份选端口并冻结配置，拒绝任意身份冲突', () => {
  const runtime = import.meta.dirname;
  const output = resolve(runtime, '../../outputs/sdk-identity-tests');
  mkdirSync(output, { recursive: true });
  const code = `
    import assert from 'node:assert/strict';
    const { SandboxBootstrap, SandboxIdentityError } = await import(${JSON.stringify(join(runtime, 'node_modules/@mobile-coder/engine/src/sandbox/bootstrap.ts'))});
    for (const platform of ['win32', 'linux']) {
      const names = ['MOBILE_CODER_DEV_PROC', 'MOBILE_WORK_DEV_PROC', 'MOBILE_WORKUAT_DEV_PROC', 'MOBILE_WORK_PUB_PROC', 'MOBILE_WORKUAT_PUB_PROC'];
      for (const [flags, port] of [
        [[], 34258], [['1'], 34258], [[undefined, '1'], 34259], [[undefined, undefined, '1'], 34260],
        [[undefined, undefined, undefined, '1'], 34261], [[undefined, undefined, undefined, undefined, '1'], 34262],
        [['0', '2', 'true'], 34258],
      ]) {
        names.forEach((name, i) => { delete process.env[name]; if (flags[i] !== undefined) process.env[name] = flags[i]; });
        let address;
        const backend = SandboxBootstrap.create({ platform, global: async () => ({ sandbox: { enabled: true } }),
          load: async selected => { address = selected; return () => ({}); } });
        await backend.configure('serve', { runtimeDirs: [${JSON.stringify(output)}] });
        names.forEach(name => { process.env[name] = '1'; });
        await backend.coordinator();
        assert.equal(address, '127.0.0.1:' + port);
        assert.deepEqual(backend.runtimeDirs(), [${JSON.stringify(output)}]);
      }
      for (const flags of [['1', '1', '0', '0', '0'], ['0', '1', '1', '0', '0'], ['0', '0', '0', '1', '1'], ['0', '0', '1', '1', '0'], ['1', '1', '1', '1', '1']]) {
        names.forEach((name, i) => { process.env[name] = flags[i]; });
        const conflicting = SandboxBootstrap.create({ platform, global: async () => ({ sandbox: { enabled: true } }) });
        await assert.rejects(conflicting.configure('serve'), SandboxIdentityError);
      }
    }
    console.log('IDENTITY_OK');
    process.exit(0);
  `;
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || 'bun', ['-e', code], {
    cwd: runtime, windowsHide: true, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, MOBILE_CODER_TEST_HOME: join(output, 'home'), MOBILE_CODER_LOG_ROOT: join(output, 'logs') },
  });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  assert.match(run.stdout, /IDENTITY_OK/);
});

test('Windows 生产/UAT 随包原生沙箱与真实 SDK 的连接目标一致', t => {
  const runtime = import.meta.dirname;
  const parent = resolve(runtime, '../../outputs/sdk-identity-tests');
  mkdirSync(parent, { recursive: true });
  const output = mkdtempSync(join(parent, 'release-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const code = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { join } from 'node:path';
    const { SandboxBootstrap } = await import(${JSON.stringify(join(runtime, 'node_modules/@mobile-coder/engine/src/sandbox/bootstrap.ts'))});
    const { prepareMobileCoderSandboxBundle, resolveMobileCoderSandboxSource } = await import(${JSON.stringify(resolve(runtime, '../../apps/desktop/scripts/prepare-mobile-coder-sandbox.mjs'))});
    for (const buildEnv of ['prod', 'uat']) {
      for (const name of ['MOBILE_CODER_DEV_PROC', 'MOBILE_WORK_DEV_PROC', 'MOBILE_WORKUAT_DEV_PROC', 'MOBILE_WORK_PUB_PROC', 'MOBILE_WORKUAT_PUB_PROC']) delete process.env[name];
      process.env[buildEnv === 'uat' ? 'MOBILE_WORKUAT_PUB_PROC' : 'MOBILE_WORK_PUB_PROC'] = '1';
      let endpoint;
      const engine = SandboxBootstrap.create({ platform: 'win32', global: async () => ({ sandbox: { enabled: true } }),
        load: async address => { endpoint = address; return () => ({}); } });
      await engine.configure('serve');
      await engine.coordinator();
      const resources = join(${JSON.stringify(output)}, buildEnv);
      const source = resolveMobileCoderSandboxSource({ source: '', buildEnv });
      const result = prepareMobileCoderSandboxBundle({ resources, source, platform: 'win32', arch: 'x64', buildEnv });
      const manifest = JSON.parse(readFileSync(join(resources, result.path, 'manifest.json'), 'utf8'));
      assert.equal(manifest.endpoint, endpoint, '随包沙箱端口必须与真实 SDK 冻结的连接端口一致');
      assert.equal(manifest.backendProcess, buildEnv === 'uat' ? 'MobileWorkUatSandPub.exe' : 'MobileWorkSandPub.exe');
    }
    console.log('RELEASE_IDENTITY_OK');
    process.exit(0);
  `;
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || 'bun', ['-e', code], {
    cwd: runtime, windowsHide: true, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, MOBILE_CODER_TEST_HOME: join(output, 'home'), MOBILE_CODER_LOG_ROOT: join(output, 'logs') },
  });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  assert.match(run.stdout, /RELEASE_IDENTITY_OK/);
});
