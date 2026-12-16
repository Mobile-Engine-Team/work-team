import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { prepareMobileCoderSandboxBundle, assertMobileCoderSandboxBundle, materializeSandboxInstallerFlag, MOBILE_CODER_SANDBOX_VERSION } from './prepare-mobile-coder-sandbox.mjs';
import { LINUX_SANDBOX_VERSION } from './prepare-linux-coder-sandbox.mjs';
import { sandboxProduct } from './sandbox-product.mjs';
import { assertMobileCoderBundle } from './prepare-mobile-coder.mjs';
import { deriveLinuxArchiveExtraResources } from './linux-install-archives.mjs';
import { materializeLinuxPreremove } from './linux-preinstall.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(desktop, '../..');
const parent = join(root, 'outputs/mc-sdk-linux-sandbox-tests');
mkdirSync(parent, { recursive: true });
function fixture(t) {
  const directory = mkdtempSync(join(parent, 'case-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const require = createRequire(import.meta.url);

test('生产/UAT 供方原包在不同 Git 换行设置下检出后字节不变', t => {
  const directories = ['prod', 'uat'].flatMap(env => {
    const product = sandboxProduct(env);
    return [
      `${product.windowsSource}-${MOBILE_CODER_SANDBOX_VERSION}`,
      ...['x86_64', 'aarch64'].map(arch => `${product.linux}-${LINUX_SANDBOX_VERSION}-${arch}`),
    ];
  });
  for (const autocrlf of ['true', 'false']) {
    const folder = fixture(t);
    cpSync(join(root, '.gitattributes'), join(folder, '.gitattributes'));
    const inputs = [];
    for (const directory of directories) {
      const relative = `vendor/mobile-coder-sandbox/${directory}`;
      const supplied = join(root, relative);
      const hashes = JSON.parse(readFileSync(join(supplied, 'SHA256SUMS.json'), 'utf8'));
      const base = directory.startsWith('win-') ? `${relative}/sandbox` : relative;
      for (const name of Object.keys(hashes)) {
        const path = `${base}/${name}`;
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        cpSync(join(root, path), join(folder, path));
        inputs.push(path);
      }
    }
    const git = args => {
      const result = spawnSync('git', ['-c', `core.autocrlf=${autocrlf}`, ...args], { cwd: folder, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
    };
    git(['init', '--quiet']);
    git(['add', '.gitattributes', 'vendor']);
    git(['checkout-index', '--all', '--prefix=checkout/']);
    for (const path of inputs) assert.deepEqual(readFileSync(join(folder, 'checkout', path)), readFileSync(join(root, path)), `core.autocrlf=${autocrlf}: ${path}`);
  }
});

test('发布配置通过实际 electron-builder schema，卸载钩子使用 fpm 入口', async () => {
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const { validateConfiguration } = builderRequire('app-builder-lib/out/util/config/config.js');
  const config = YAML.parse(readFileSync(join(desktop, 'electron-builder.yml'), 'utf8'));
  await validateConfiguration(config);
  for (const target of ['deb', 'rpm']) assert.ok(config[target].fpm.includes('--before-remove=build/linux-before-remove.sh'));
});
const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
const { FileMatcher, copyFiles } = builderRequire('app-builder-lib/out/fileMatcher.js');
for (const arch of ['x64', 'arm64']) for (const buildEnv of ['uat', 'prod']) test(`Linux ${arch} ${buildEnv} 原包校验、SDK 清单关联和真实发布拷贝`, async t => {
  const resources = join(fixture(t), 'resources');
  const sandbox = prepareMobileCoderSandboxBundle({ resources, platform: 'linux', arch, buildEnv });
  assert.equal(sandbox.version, LINUX_SANDBOX_VERSION);
  const bundled = assertMobileCoderSandboxBundle(resources, 'linux', arch);
  assert.equal(bundled.buildEnv, buildEnv);
  assert.throws(() => assertMobileCoderSandboxBundle(resources, 'linux', arch, buildEnv === 'prod' ? 'uat' : 'prod'), /发布环境/);
  const selectedProduct = sandboxProduct(buildEnv);
  const port = selectedProduct.port;
  assert.equal(bundled.endpoint, `127.0.0.1:${port}`);
  assert.equal(existsSync(join(resources, sandbox.path, 'config-uat.json')), false);
  const product = selectedProduct.linux;
  assert.equal(bundled.service, `${product}.service`);
  const original = join(root, `vendor/mobile-coder-sandbox/${product}-${LINUX_SANDBOX_VERSION}-${arch === 'x64' ? 'x86_64' : 'aarch64'}`);
  const archive = `${product}-${LINUX_SANDBOX_VERSION}.tar.gz`;
  const bundledArchive = join(resources, sandbox.path, archive);
  assert.deepEqual(readFileSync(bundledArchive), readFileSync(join(original, archive)));
  assert.deepEqual(readFileSync(join(resources, sandbox.path, 'install.sh')), readFileSync(join(original, 'install.sh')));
  assert.equal(existsSync(join(resources, sandbox.path, 'config.json')), false);
  const selected = JSON.parse(spawnSync('tar', ['-xOzf', bundledArchive, 'config.json']).stdout);
  assert.equal(selected.grpc_port, port);
  assert.equal(selected.plugin_id, buildEnv === 'uat' ? 'mobilework-sandbox-uat-pub' : 'mobilework-sandbox-pub');
  const service = spawnSync('tar', ['-xOzf', bundledArchive, `${product}.service`], { encoding: 'utf8' }).stdout;
  assert.ok(service.includes(`ExecStart=/usr/local/${product}/${product}-daemon --config /usr/local/${product}/sandbox.conf`));
  const preload = spawnSync('tar', ['-xOzf', bundledArchive, `${product}-preload.so`]).stdout;
  assert.ok(preload.includes(Buffer.from(selectedProduct.marker)));

  assert.equal(assertMobileCoderSandboxBundle(resources, 'linux', arch).protectionVerified, false);
  const runtime = join(resources, 'mobile-coder-runtime');
  mkdirSync(join(runtime, 'node_modules'), { recursive: true });
  const manifest = { engineProvider: 'mobile-coder', platform: 'linux', arch, packages: {}, hashes: {}, sandbox };
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(assertMobileCoderBundle(resources, 'linux', arch).sandbox.version, LINUX_SANDBOX_VERSION);
  const config = YAML.parse(readFileSync(join(desktop, 'electron-builder.yml'), 'utf8'));
  const other = arch === 'x64' ? 'arm64' : 'x64';
  mkdirSync(join(resources, `mobile-coder-sandbox/linux-${other}`));
  writeFileSync(join(resources, `mobile-coder-sandbox/linux-${other}/wrong-arch`), 'must not ship');
  const fakeDesktop = dirname(resources);
  materializeSandboxInstallerFlag({ desktopRoot: fakeDesktop, platform: 'linux', arch });
  for (const [name, entries] of [['appimage', config.linux.extraResources], ['deb-rpm', deriveLinuxArchiveExtraResources(config.linux.extraResources)]]) {
    const destination = join(fakeDesktop, name);
    const entry = entries.find(item => item.to === 'mobile-coder-sandbox');
    await copyFiles([new FileMatcher(join(resources, 'mobile-coder-sandbox'), join(destination, 'mobile-coder-sandbox'), value => value.replaceAll('${arch}', arch), entry.filter)], null, false);
    assert.deepEqual(readdirSync(join(destination, 'mobile-coder-sandbox')).sort(), ['linux-engine-provider', `linux-${arch}`].sort());
    assert.equal(assertMobileCoderSandboxBundle(destination, 'linux', arch).version, LINUX_SANDBOX_VERSION);
  }
  manifest.sandbox.manifestSha256 = 'bad';
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => assertMobileCoderBundle(resources, 'linux', arch), /清单哈希/);
  const manifestFile = join(resources, sandbox.path, 'manifest.json');
  writeFileSync(manifestFile, JSON.stringify({ ...bundled, endpoint: '127.0.0.1:34258' }));
  assert.throws(() => assertMobileCoderSandboxBundle(resources, 'linux', arch), /发布清单/);
  writeFileSync(manifestFile, JSON.stringify(bundled));
  writeFileSync(join(resources, sandbox.path, 'install.sh'), 'tampered');
  assert.throws(() => assertMobileCoderSandboxBundle(resources, 'linux', arch), /SHA-256/);
});
test('拒绝错误 ELF 架构、损坏原包、遗漏资源和不支持的架构', t => {
  const folder = fixture(t);
  const source = join(folder, 'source');
  const prod = sandboxProduct('prod');
  cpSync(join(root, `vendor/mobile-coder-sandbox/${prod.linux}-${LINUX_SANDBOX_VERSION}-x86_64`), source, { recursive: true });
  const input = { source, resources: join(folder, 'resources'), platform: 'linux', arch: 'x64', buildEnv: 'prod' };
  assert.throws(() => prepareMobileCoderSandboxBundle({ ...input, buildEnv: 'uat' }), /文件清单/);
  assert.throws(() => prepareMobileCoderSandboxBundle({ ...input, arch: 'arm64' }), /ELF/);
  assert.throws(() => prepareMobileCoderSandboxBundle({ ...input, arch: 'ia32' }), /不支持架构/);
  writeFileSync(join(source, `${prod.linux}-${LINUX_SANDBOX_VERSION}.tar.gz`), 'damaged');
  assert.throws(() => prepareMobileCoderSandboxBundle(input), /SHA-256/);
  rmSync(join(source, 'install.sh'));
  assert.throws(() => prepareMobileCoderSandboxBundle(input), /文件清单/);
});

const bash = process.platform === 'win32'
  ? resolve(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../bin/bash.exe') : '/bin/bash';
const posix = path => path.replaceAll('\\', '/').replace(/^([A-Z]):/i, (_, drive) => '/' + drive.toLowerCase());
for (const product of ['MobileWorkSandPub', 'MobileWorkUatSandPub']) test(`Linux ${product} 安装入口：首次安装、升级、失败、权限、架构与完整性边界`, { skip: !existsSync(bash) }, t => {
  const folder = fixture(t);
  const bundle = join(folder, 'linux-x64');
  const bin = join(folder, 'bin');
  mkdirSync(bundle); mkdirSync(bin);
  cpSync(join(desktop, 'scripts/install-coder-sandbox-linux.sh'), join(bundle, 'setup.sh'));
  const installer = '#!/bin/sh\necho "installer:$*" >> "$CALLS"\nexit "${STUB_INSTALL_EXIT:-0}"\n';
  writeFileSync(join(bundle, 'install.sh'), installer);
  writeFileSync(join(bundle, 'SHA256SUMS'), createHash('sha256').update(installer).digest('hex') + '  install.sh\n');
  writeFileSync(join(bundle, `${product}-${LINUX_SANDBOX_VERSION}.tar.gz.md5`), 'fixture-md5');
  const stubs = {
    uname: '#!/bin/sh\nif [ "$1" = -s ]; then echo Linux; else echo "${STUB_ARCH:-x86_64}"; fi\n',
    id: '#!/bin/sh\necho "${STUB_UID:-0}"\n',
    python3: '#!/bin/sh\nif [ "$1" = -c ]; then case "$2" in *service*) echo "$STUB_PRODUCT";; *) echo ' + LINUX_SANDBOX_VERSION + ';; esac; else cat >/dev/null; exit "${STUB_VERSION_EXIT:-0}"; fi\n',
    systemctl: '#!/bin/sh\necho "service:$*" >> "$CALLS"\ncase "$1" in show) echo "${STUB_STATE:-not-found}";; cat) echo "ExecStart=/usr/local/$STUB_PRODUCT/$STUB_PRODUCT-daemon --config /usr/local/$STUB_PRODUCT/sandbox.conf"; if [ "${STUB_CUSTOM_SERVICE:-0}" = 1 ]; then echo "ExecStart=/custom/daemon"; fi;; is-active) exit "${STUB_ACTIVE_EXIT:-0}";; *) exit 99;; esac\n',
  };
  for (const [name, source] of Object.entries(stubs)) writeFileSync(join(bin, name), source, { mode: 0o755 });
  if (process.platform === 'darwin') {
    // 夹具模拟 Linux 安装器；macOS 用 shasum 替代 sha256sum。
    writeFileSync(join(bin, 'sha256sum'), '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$@"\n', { mode: 0o755 });
  }
  const calls = join(folder, 'calls');
  function run(env = {}) {
    writeFileSync(calls, '');
    const result = spawnSync(bash, ['-c', 'export PATH="$1:/usr/bin:/bin"; exec /bin/sh "$2"', 'test', posix(bin), posix(join(bundle, 'setup.sh'))], { encoding: 'utf8', env: { ...process.env, CALLS: posix(calls), STUB_PRODUCT: product, ...env } });
    return { ...result, calls: readFileSync(calls, 'utf8') };
  }
  for (const state of ['not-found', 'loaded']) {
    const result = run({ STUB_STATE: state });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, new RegExp(`installer:${state === 'loaded' ? 'upgrade' : 'install'} --package`));
    assert.match(result.calls, /--md5 fixture-md5/);
    assert.ok(result.calls.includes(`service:is-active --quiet ${product}.service`));
    assert.ok(result.calls.includes(`${product}-${LINUX_SANDBOX_VERSION}.tar.gz`));
  }
  for (const env of [{ STUB_PRODUCT: 'MobileCoderSandbox' }, { STUB_UID: '1000' }, { STUB_ARCH: 'aarch64' }, { STUB_STATE: 'error' }, { STUB_STATE: 'loaded', STUB_VERSION_EXIT: '1' }, { STUB_STATE: 'loaded', STUB_CUSTOM_SERVICE: '1' }]) {
    const result = run(env);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /installer:/);
  }
  assert.notEqual(run({ STUB_INSTALL_EXIT: '8' }).status, 0);
  assert.notEqual(run({ STUB_ACTIVE_EXIT: '3' }).status, 0);
  writeFileSync(join(bundle, 'install.sh'), 'corrupt');
  assert.notEqual(run().status, 0);
});
test('供方安装器与宿主入口通过 shell 语法检查', { skip: !existsSync(bash) }, () => {
  const scripts = [join(desktop, 'scripts/install-coder-sandbox-linux.sh'), join(desktop, 'build/linux-after-install.sh'), join(desktop, 'build/linux-before-remove.template.sh'), ...['MobileWorkSandPub', 'MobileWorkUatSandPub'].flatMap(product => ['x86_64', 'aarch64'].map(arch => join(root, `vendor/mobile-coder-sandbox/${product}-${LINUX_SANDBOX_VERSION}-${arch}/install.sh`)))];
  for (const script of scripts) {
    const result = spawnSync(bash, ['-n', posix(script)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('Linux 卸载钩子区分移除/升级/共享，供方失败时保留包', { skip: !existsSync(bash) }, t => {
  const config = YAML.parse(readFileSync(join(desktop, 'electron-builder.yml'), 'utf8'));
  assert.ok(config.deb.fpm.includes('--before-remove=build/linux-before-remove.sh'));
  assert.ok(config.rpm.fpm.includes('--before-remove=build/linux-before-remove.sh'));
  const folder = fixture(t);
  const app = join(folder, 'MobileWork');
  const sandbox = join(app, 'resources/mobile-coder-sandbox');
  const script = join(folder, 'remove.sh');
  const bin = join(folder, 'bin');
  const calls = join(folder, 'remove-calls');
  mkdirSync(bin);
  mkdirSync(join(folder, 'build'));
  cpSync(join(desktop, 'build/linux-before-remove.template.sh'), join(folder, 'build/linux-before-remove.template.sh'));
  const materialized = materializeLinuxPreremove(folder, { env: 'prod', executableName: 'MobileWork', packageName: 'mobilework-public' });
  const rendered = readFileSync(materialized, 'utf8');
  assert.ok(rendered.includes("mw_install_dir='/opt/CMCC/MobileWork'"));
  assert.doesNotMatch(rendered, /@MW_|\$\{installDir\}/);
  writeFileSync(script, rendered.replaceAll('/opt/CMCC/MobileWork', posix(app)));
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho "$STUB_ARCH"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'readlink'), '#!/bin/sh\nif [ "$STUB_RUNNING" = 1 ]; then echo "$STUB_APP/MobileWork"; else /usr/bin/readlink "$@"; fi\n', { mode: 0o755 });
  for (const arch of ['x64', 'arm64']) {
    mkdirSync(join(sandbox, `linux-${arch}`), { recursive: true });
    writeFileSync(join(sandbox, `linux-${arch}/install.sh`), `#!/bin/sh\nPRODUCT="MobileWorkSandPub"\necho "${arch}:$*" >> "$CALLS"\nexit "$STUB_EXIT"\n`);
  }
  const marker = join(sandbox, 'linux-engine-provider');
  function run(action, { provider = 'mobile-coder', arch = 'x86_64', exit = '0', running = '0' } = {}) {
    writeFileSync(marker, provider); writeFileSync(calls, '');
    const result = spawnSync(bash, ['-c', 'export PATH="$1:/usr/bin:/bin"; exec /bin/bash "$2" "$3"', 'remove-test', posix(bin), posix(script), action], {
      encoding: 'utf8', env: { ...process.env, CALLS: posix(calls), STUB_ARCH: arch, STUB_EXIT: exit, STUB_RUNNING: running, STUB_APP: posix(app) },
    });
    return { ...result, calls: readFileSync(calls, 'utf8') };
  }
  for (const action of ['remove', 'purge', '0']) {
    const result = run(action); assert.equal(result.status, 0, result.stderr); assert.equal(result.calls.trim(), 'x64:uninstall');
  }
  for (const action of ['upgrade', '1', 'failed-upgrade', '']) {
    const result = run(action); assert.equal(result.status, 0, result.stderr); assert.equal(result.calls, '');
  }
  assert.equal(run('remove', { arch: 'aarch64' }).calls.trim(), 'arm64:uninstall');
  assert.equal(run('remove', { provider: 'opencode' }).calls, '');
  assert.equal(run('remove', { exit: '7' }).status, 7);
  assert.equal(run('remove', { running: '1' }).status, 1);
  const other = join(folder, 'MobileWork-UAT/resources/mobile-coder-runtime');
  mkdirSync(other, { recursive: true }); writeFileSync(join(other, 'manifest.json'), '{}');
  const shared = run('remove'); assert.equal(shared.status, 0); assert.equal(shared.calls, '');
  const otherInstaller = join(dirname(other), 'mobile-coder-sandbox/linux-x64/install.sh');
  mkdirSync(dirname(otherInstaller), { recursive: true });
  writeFileSync(otherInstaller, 'PRODUCT="MobileWorkUatSandPub"\n');
  assert.equal(run('remove').calls.trim(), 'x64:uninstall');
  writeFileSync(otherInstaller, 'PRODUCT="MobileWorkSandbox"\n');
  assert.equal(run('remove').calls.trim(), 'x64:uninstall');
  writeFileSync(otherInstaller, 'PRODUCT="MobileWorkSandPub"\n');
  assert.equal(run('remove').calls, '');
  rmSync(join(other, 'manifest.json'));
  rmSync(join(sandbox, 'linux-x64/install.sh'));
  assert.notEqual(run('remove').status, 0);
});

test('实际生成的 deb/rpm 钩子按发布引擎调用目标架构安装器并传播失败', { skip: !existsSync(bash) }, t => {
  const folder = fixture(t);
  const build = join(folder, 'build');
  mkdirSync(build);
  cpSync(join(desktop, 'build/linux-after-install.sh'), join(build, 'linux-after-install.sh'));
  const generated = readFileSync(join(build, 'linux-after-install.sh'), 'utf8');
  const start = generated.indexOf('# 发布引擎标记由 beforePack');
  const end = generated.indexOf('# 正常卸载在 beforeRemove', start);
  assert(end > start);
  assert(start > generated.indexOf('# ---- MobileWork 安装期解压结束'));
  const script = join(folder, 'hook.sh');
  writeFileSync(script, generated.slice(start, end).replaceAll('${installDir}', posix(folder)));
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho "$STUB_ARCH"\n', { mode: 0o755 });
  const sandbox = join(folder, 'resources/mobile-coder-sandbox');
  for (const arch of ['x64', 'arm64']) {
    mkdirSync(join(sandbox, `linux-${arch}`), { recursive: true });
    writeFileSync(join(sandbox, `linux-${arch}/setup.sh`), `#!/bin/sh\necho ${arch}\nexit "${'${STUB_EXIT:-0}'}"\n`);
  }
  function run(provider, machine = 'x86_64', exit = '0') {
    writeFileSync(join(sandbox, 'linux-engine-provider'), provider);
    return spawnSync(bash, ['-c', 'export PATH="$1:/usr/bin:/bin"; exec /bin/bash "$2"', 'hook-test', posix(bin), posix(script)], { encoding: 'utf8', env: { ...process.env, STUB_ARCH: machine, STUB_EXIT: exit } });
  }
  for (const [machine, arch] of [['x86_64', 'x64'], ['aarch64', 'arm64']]) {
    const result = run('mobile-coder', machine);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), arch);
  }
  assert.equal(run('opencode').stdout, '');
  assert.equal(run('opencode').status, 0);
  assert.notEqual(run('invalid').status, 0);
  assert.notEqual(run('mobile-coder', 'mips').status, 0);
  assert.notEqual(run('mobile-coder', 'x86_64', '9').status, 0);
  rmSync(join(sandbox, 'linux-engine-provider'));
  mkdirSync(join(folder, 'resources/mobile-coder-runtime'));
  writeFileSync(join(folder, 'resources/mobile-coder-runtime/manifest.json'), '{}');
  const missing = spawnSync(bash, [posix(script)], { encoding: 'utf8' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing sandbox/);
});
