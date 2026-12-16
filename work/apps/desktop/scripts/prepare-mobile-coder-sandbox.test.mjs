import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { assertMobileCoderSandboxBundle, materializeSandboxInstallerFlag, MOBILE_CODER_SANDBOX_VERSION, prepareMobileCoderSandboxBundle, resolveMobileCoderSandboxSource } from './prepare-mobile-coder-sandbox.mjs';
import { assertMobileCoderBundle } from './prepare-mobile-coder.mjs';
import { sandboxProduct } from './sandbox-product.mjs';

const parent = resolve(import.meta.dirname, '../../../outputs/mc-sdk-package-tests');
mkdirSync(parent, { recursive: true });
function fixture() {
  const root = mkdtempSync(join(parent, 'sandbox-'));
  const source = join(root, 'supplier');
  const resources = join(root, 'resources');
  const product = sandboxProduct('prod');
  const name = product.windows;
  const paths = [
    'files.json', 'install.bat', `${name}Install.exe`, `${name}InstallCore.dll`, 'msvcp140.dll', 'vcruntime140.dll', 'version.json',
    ...['cache.db', 'config.json', `${name}.exe`, `${name}Core.dll`, `${product.driver}.dll`, `${name}Monitor.exe`, 'MSBoxSm2.dll', 'msbx_rules.db', 'msvcp140.dll', 'selfcheck.data', 'vcruntime140.dll', 'zlib.dll'].map(file => `${name}/${file}`),
    `${name}/driver/x64/${product.driver}.sys`, `${name}/driver/x86/${product.driver}.sys`,
  ];
  for (const file of paths) {
    const target = join(source, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file === 'version.json' ? JSON.stringify({ version: MOBILE_CODER_SANDBOX_VERSION }) : `供方原始字节:${file}`);
  }
  for (const file of paths.filter(file => /\.(exe|dll|sys)$/.test(file))) {
    const machine = file.includes('/driver/x64/') ? 0x8664 : 0x14c;
    const bytes = Buffer.alloc(128);
    bytes.writeUInt16LE(0x5a4d, 0);
    bytes.writeUInt32LE(64, 60);
    bytes.writeUInt32LE(0x4550, 64);
    bytes.writeUInt16LE(machine, 68);
    writeFileSync(join(source, file), bytes);
  }
  return { root, source, resources, paths };
}
const importBundle = data => prepareMobileCoderSandboxBundle({ buildEnv: 'prod', ...data, platform: 'win32', arch: 'x64' });

test('干净目录无需 Git 主仓库或外部材料即可定位并准备沙箱', () => {
  const data = fixture();
  const supplied = join(data.root, `vendor/mobile-coder-sandbox/${sandboxProduct('prod').windowsSource}-${MOBILE_CODER_SANDBOX_VERSION}/sandbox`);
  cpSync(data.source, supplied, { recursive: true });
  const source = resolveMobileCoderSandboxSource({ root: data.root, source: '', buildEnv: 'prod' });
  assert.equal(source, supplied);
  assert.equal(importBundle({ ...data, source }).bundled, true);
  assert.throws(() => resolveMobileCoderSandboxSource({ root: join(data.root, 'missing-checkout'), source: '' }), /缺少分支内/);
});

test('Windows x64 保留选中载荷字节、校验21文件，不将打包声明为保护生效', () => {
  const data = fixture();
  const result = importBundle(data);
  assert.equal(result.bundled, true);
  assert.equal(result.protectionVerified, false);
  const bundle = join(data.resources, result.path);
  const manifest = assertMobileCoderSandboxBundle(data.resources, 'win32', 'x64');
  assert.equal(Object.keys(manifest.hashes).length, data.paths.length);
  for (const file of data.paths) assert.deepEqual(readFileSync(join(bundle, 'sandbox', file)), readFileSync(join(data.source, file)));
  assert.equal(existsSync(join(bundle, `sandbox/${sandboxProduct('prod').windows}/config-uat.json`)), false);
  assert.equal(result.manifestSha256, createHash('sha256').update(readFileSync(join(bundle, 'manifest.json'))).digest('hex'));
  assert.equal(importBundle(data).manifestSha256, result.manifestSha256);
});

test('Windows 原包按环境分开，生产与 UAT 往返切换不混入旧载荷', () => {
  const { resources } = fixture();
  for (const buildEnv of ['prod', 'uat', 'prod']) {
    const selected = sandboxProduct(buildEnv);
    const name = selected.windows;
    const source = resolveMobileCoderSandboxSource({ source: '', buildEnv });
    const result = prepareMobileCoderSandboxBundle({ resources, source, platform: 'win32', arch: 'x64', buildEnv });
    const manifest = assertMobileCoderSandboxBundle(resources, 'win32', 'x64');
    assert.equal(manifest.buildEnv, buildEnv);
    assert.throws(() => assertMobileCoderSandboxBundle(resources, 'win32', 'x64', buildEnv === 'prod' ? 'uat' : 'prod'), /发布环境/);
    assert.equal(manifest.endpoint, `127.0.0.1:${selected.port}`);
    assert.equal(manifest.backendProcess, `${name}.exe`);
    assert.equal(manifest.driver, selected.driver);
    assert.equal(manifest.installer, `sandbox/${name}Install.exe`);
    assert.equal(Object.keys(manifest.hashes).length, 21);
    assert.equal(existsSync(join(resources, result.path, `sandbox/${name}/config-uat.json`)), false);
    for (const file of Object.keys(manifest.hashes)) assert.deepEqual(readFileSync(join(resources, result.path, 'sandbox', file)), readFileSync(join(source, file)));
    const other = sandboxProduct(buildEnv === 'uat' ? 'prod' : 'uat').windows;
    assert.equal(existsSync(join(resources, result.path, 'sandbox', other)), false);
    assert.throws(() => prepareMobileCoderSandboxBundle({ resources, source, platform: 'win32', arch: 'x64', buildEnv: buildEnv === 'prod' ? 'uat' : 'prod' }), /文件清单/);
  }
  assert.throws(() => prepareMobileCoderSandboxBundle({ resources, buildEnv: 'invalid' }), /不支持/);
});

test('拒绝错平台、错版本、驱动架构错误、缺失文件及未知文件', () => {
  const data = fixture();
  assert.deepEqual(prepareMobileCoderSandboxBundle({ ...data, platform: 'darwin', arch: 'x64' }).bundled, false);
  assert.throws(() => prepareMobileCoderSandboxBundle({ ...data, platform: 'win32', arch: 'arm64' }), /仅支持 Windows x64/);
  assert.throws(() => assertMobileCoderSandboxBundle(data.resources, 'darwin', 'x64'), /仅支持 Windows x64/);
  const version = join(data.source, 'version.json');
  writeFileSync(version, JSON.stringify({ version: '2.5.0.3' }));
  assert.throws(() => importBundle(data), /版本/);
  writeFileSync(version, JSON.stringify({ version: MOBILE_CODER_SANDBOX_VERSION }));
  const prod = sandboxProduct('prod');
  const driver = join(data.source, `${prod.windows}/driver/x64/${prod.driver}.sys`);
  const originalDriver = readFileSync(driver);
  writeFileSync(driver, 'wrong-driver');
  assert.throws(() => importBundle(data), /PE 平台/);
  writeFileSync(driver, originalDriver);
  writeFileSync(join(data.source, 'extra.log'), 'private');
  assert.throws(() => importBundle(data), /清单不完整或包含未知文件/);
  rmSync(join(data.source, 'extra.log'));
  rmSync(join(data.source, 'files.json'));
  assert.throws(() => importBundle(data), /清单不完整/);
});

test('Windows 管理员入口只校验模式使用对应产品签名、驱动和端口', {
  skip: process.platform !== 'win32' ? '仅 Windows 校验签名' : spawnSync('pwsh', ['--version'], { windowsHide: true }).error?.code === 'ENOENT' && '独立管理员辅助脚本需要 PowerShell 7；NSIS 安装器测试不依赖它',
}, t => {
  const data = fixture();
  t.after(() => rmSync(data.root, { recursive: true, force: true }));
  for (const buildEnv of ['prod', 'uat']) {
    const sandbox = prepareMobileCoderSandboxBundle({ resources: data.resources, source: resolveMobileCoderSandboxSource({ source: '', buildEnv }), platform: 'win32', arch: 'x64', buildEnv });
    const bundle = join(data.resources, sandbox.path);
    const quote = value => `'${value.replaceAll("'", "''")}'`;
    const command = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); & ${quote(join(import.meta.dirname, 'install-coder-sandbox.ps1'))} -SandboxRoot ${quote(join(bundle, 'sandbox'))} -InstallRoot ${quote(join(data.root, 'install'))} -DataRoot ${quote(join(data.root, 'data'))} -LogRoot ${quote(join(data.root, 'logs'))} -ValidateOnly`;
    const args = ['-NoProfile', '-Command', command];
    const result = spawnSync('pwsh', args, { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    const request = JSON.parse(result.stdout);
    const selected = sandboxProduct(buildEnv);
    assert.equal(request.backendProcess, `${selected.windows}.exe`);
    assert.equal(request.driver, selected.driver);
    assert.equal(request.endpoint, `127.0.0.1:${selected.port}`);
    assert.equal(existsSync(join(data.root, 'install')), false);
    assert.equal(existsSync(join(data.root, 'logs')), false);
    const manifestFile = join(bundle, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    manifest.endpoint = '127.0.0.1:34258';
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const invalid = spawnSync('pwsh', args, { encoding: 'utf8', windowsHide: true });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /端口与产品身份不一致/);
  }
});

test('拒绝篡改自校验文件、缺少哈希、虚假保护声明及供应目录链接', () => {
  const data = fixture();
  const result = importBundle(data);
  const root = join(data.resources, result.path);
  const selfcheck = join(root, `sandbox/${sandboxProduct('prod').windows}/selfcheck.data`);
  const original = readFileSync(selfcheck);
  writeFileSync(selfcheck, 'changed');
  assert.throws(() => assertMobileCoderSandboxBundle(data.resources, 'win32', 'x64'), /哈希/);
  writeFileSync(selfcheck, original);
  const manifestPath = join(root, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const savedHash = manifest.hashes['files.json'];
  delete manifest.hashes['files.json'];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => assertMobileCoderSandboxBundle(data.resources, 'win32', 'x64'), /哈希清单不完整/);
  manifest.hashes['files.json'] = savedHash;
  manifest.protectionVerified = true;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => assertMobileCoderSandboxBundle(data.resources, 'win32', 'x64'), /保护状态/);
  const link = join(data.root, 'supplier-link');
  symlinkSync(data.source, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => importBundle({ ...data, source: link }), /符号链接/);
});

test('显式资源地址不存在时不偷偷回退；不能将发布输出放进供方目录', () => {
  const data = fixture();
  assert.throws(() => resolveMobileCoderSandboxSource({ source: join(data.root, 'missing') }), /不存在/);
  assert.throws(() => importBundle({ ...data, resources: data.source }), /不能放在供方原始目录内部/);
});

test('NSIS 启用标志只跟随 mobile-coder 与目标平台', () => {
  const { root } = fixture();
  assert.equal(materializeSandboxInstallerFlag({ desktopRoot: root, platform: 'win32', arch: 'x64' }), true);
  assert.match(readFileSync(join(root, 'build/installer-sandbox.nsh'), 'utf8'), /!define MW_CODER_SANDBOX_ENABLED/);
  for (const buildEnv of ['prod', 'uat']) {
    const selected = sandboxProduct(buildEnv);
    materializeSandboxInstallerFlag({ desktopRoot: root, platform: 'win32', arch: 'x64', buildEnv });
    const macros = readFileSync(join(root, 'build/installer-sandbox.nsh'), 'utf8');
    assert.ok(macros.includes(`!define MW_SANDBOX_PRODUCT "${selected.windows}"`));
    assert.ok(macros.includes(`!define MW_SANDBOX_DRIVER "${selected.driver}"`));
    assert.ok(macros.includes(`!define MW_SANDBOX_APP_NAME "${buildEnv === 'uat' ? 'MobileWork_UAT' : 'MobileWork'}"`));
  }
  for (const config of [{ platform: 'linux', arch: 'x64' }, { platform: 'win32', arch: 'arm64' }]) {
    assert.equal(materializeSandboxInstallerFlag({ desktopRoot: root, ...config }), false);
    assert.doesNotMatch(readFileSync(join(root, 'build/installer-sandbox.nsh'), 'utf8'), /!define MW_CODER_SANDBOX_ENABLED/);
  }
  assert.equal(readdirSync(join(root, 'build')).length, 1);
});

test('SDK 发布校验关联沙箱清单摘要并校验沙箱原始文件，不能只放一个 bundled 标志', () => {
  const data = fixture();
  const sandbox = importBundle(data);
  const root = join(data.resources, 'mobile-coder-runtime');
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  const entry = 'mobile-coder-runtime/serve.ts';
  writeFileSync(join(data.resources, entry), 'entry');
  const manifest = { engineProvider: 'mobile-coder', platform: 'win32', arch: 'x64', packages: {}, sandbox: { ...sandbox }, hashes: { [entry]: createHash('sha256').update('entry').digest('hex') } };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(assertMobileCoderBundle(data.resources, 'win32', 'x64').sandbox.version, MOBILE_CODER_SANDBOX_VERSION);
  assert.throws(() => assertMobileCoderBundle(data.resources, 'win32', 'x64', 'uat'), /发布环境/);
  manifest.sandbox.manifestSha256 = 'untrusted';
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => assertMobileCoderBundle(data.resources, 'win32', 'x64'), /清单哈希/);
  manifest.sandbox = sandbox;
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  const file = join(data.resources, sandbox.path, 'sandbox/files.json');
  writeFileSync(file, 'tampered');
  assert.throws(() => assertMobileCoderBundle(data.resources, 'win32', 'x64'), /资源哈希/);
});
