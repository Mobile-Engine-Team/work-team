import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mobileworkEngineHostRoot } from '../../packages/mobilework-paths/index.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const runtime = path.join(repo, 'outputs/venusguard-validation/runtime');
const load = file => import(pathToFileURL(path.join(runtime, 'dist', file)).href);
const platform = await load('platform.js');
const credentials = await load('report/transport/credentials.js');
const device = await load('report/envelope/device-id.js');
const base = path.join(repo, 'outputs/venusguard-validation/host-root-fixture');
for (const channel of ['cmcc/.mobilework', 'cmcc/.mobilework_uat', 'cmcc/.mobilework_dev']) {
  test(`${channel} 使用显式持久根，账号目录及虚拟 HOME 不改变握手位置`, () => {
    const root = path.join(base, channel);
    for (const account of ['account-a', 'account-b']) {
      const env = { MOBILEWORK_HOST_ROOT: root, HOME: path.join(base, 'virtual-home'), USERPROFILE: base,
        MOBILE_CODER_CONFIG_DIR: path.join(base, 'virtual-home', channel, 'users', account, 'skills-activated') };
      assert.equal(platform.getHostRoot(env), root);
      assert.equal(platform.getHostRoot(env), mobileworkEngineHostRoot(env));
      assert.deepEqual(platform.getMobileWorkRootPaths(env), [root]);
      assert.deepEqual(credentials.resolveIdentityFilePaths(env), [path.join(root, 'current-account.json'), path.join(root, 'session.json')]);
      assert.deepEqual(device.resolveDeviceIdFilePaths(env), [path.join(root, 'config/device-id.json')]);
    }
  });
}
test('显式文件覆盖仍有效，不扫描其他渠道', () => {
  const root = path.join(base, 'cmcc/.mobilework_dev');
  const identity = path.join(base, 'explicit-account.json');
  const deviceFile = path.join(base, 'explicit-device.json');
  const env = { MOBILEWORK_HOST_ROOT: root, VENUSGUARD_IDENTITY_FILE: identity, VENUSGUARD_DEVICE_ID_FILE: deviceFile,
    MOBILEWORK_SERVER_CONFIG: path.join(base, '.mobilework-uat/config/server.json'), USERPROFILE: base, HOME: base };
  assert.deepEqual(credentials.resolveIdentityFilePaths(env), [identity, path.join(root, 'current-account.json'), path.join(root, 'session.json')]);
  assert.deepEqual(device.resolveDeviceIdFilePaths(env), [deviceFile, path.join(root, 'config/device-id.json')]);
});
test('空值和相对根回退旧宿主逻辑，旧 UAT 渠道优先级不变', () => {
  const root = path.join(base, '.mobilework-uat');
  for (const value of ['', '  ', 'relative-root']) {
    const env = { MOBILEWORK_HOST_ROOT: value, MOBILE_CODER_CONFIG_DIR: path.join(root, 'skills-activated'), USERPROFILE: base, HOME: base };
    assert.equal(platform.getHostRoot(env), root);
    assert.equal(platform.getMobileWorkRootPaths(env)[0], root);
  }
});
test('Windows 斜杠和 UNC 根按绝对路径规范化', { skip: process.platform !== 'win32' }, () => {
  for (const root of ['E:/host root/public', '\\\\server\\share\\public']) {
    assert.equal(platform.getHostRoot({ MOBILEWORK_HOST_ROOT: ` ${root} ` }), path.resolve(root));
  }
});
test('插件实例 ID 按渠道稳定，账号切换不改 ID；旧宿主算法不变', () => {
  const moduleUrl = pathToFileURL(path.join(runtime, 'dist/report/envelope/ids.js')).href;
  const id = env => execFileSync(process.execPath, ['--input-type=module', '-e',
    `const m=await import(${JSON.stringify(moduleUrl)});console.log(m.getPluginId());`],
  { env: { ...process.env, MOBILEWORK_HOST_ROOT: '', ...env }, encoding: 'utf8', windowsHide: true }).trim();
  const root = path.join(base, 'cmcc/.mobilework_dev');
  const expected = createHash('md5').update(path.join(root, 'skills-activated').replaceAll('/', '\\')).digest('hex');
  for (const account of ['a', 'b']) assert.equal(id({ MOBILEWORK_HOST_ROOT: root,
    MOBILE_CODER_CONFIG_DIR: path.join(base, 'virtual/users', account, 'skills-activated') }), expected);
  assert.notEqual(id({ MOBILEWORK_HOST_ROOT: path.join(base, 'cmcc/.mobilework_uat') }), expected);
  const legacy = path.join(base, '.mobilework-uat');
  assert.equal(id({ MOBILE_CODER_CONFIG_DIR: path.join(legacy, 'users/a/skills-activated') }),
    createHash('md5').update(path.join(legacy, 'skills-activated').replaceAll('/', '\\')).digest('hex'));
});