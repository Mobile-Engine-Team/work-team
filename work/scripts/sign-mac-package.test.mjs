import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { chooseArchitecture, selectPackages, processPackages } from './mac-signing-selection.mjs';
import { createHash } from 'node:crypto';

import { chooseOutputDirectory, createOutputDirectory, defaultOutputDirectory, inferOutputVersion } from './mac-signing-output.mjs';
import { parseOptions, inputPath } from './sign-mac-package.mjs';
import { discoverPackages, inventoryCode, createDmg, withMountedDmg, preparePackage, repackArchives, run, signPrepared, writeArtifactMetadata } from './mac-signing-artifacts.mjs';
import { prepareSigningKeychain } from '../apps/desktop/scripts/libreoffice-sign.mjs';
import { createArchiveSync, extractArchiveSync } from '../apps/desktop/electron/mobilework/archive-7z.mjs';

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const YAML = require('yaml');
const { notarizeMacAppBundle, runNotaryCommand } = require('./scripts/electron-after-sign.cjs');
const uuid = '12345678-1234-1234-1234-123456789abc';
const scratch = resolve('outputs/mac-signing-tests');
mkdirSync(scratch, { recursive: true });
function temp(t) {
  const dir = mkdtempSync(join(scratch, 'case-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('参数拒绝密码参数、未知参数和缺值，保留重复输入及空格路径', () => {
  const options = parseOptions(['--input', 'a b', '--input', 'c', '--profile', 'enterprise', '--inspect']);
  assert.equal(options.inputs.length, 2);
  assert.equal(options.profile, 'enterprise');
  for (const args of [['--password', 'secret'], ['--p12'], ['--p12', '--inspect'], ['--inspect', '--dry-run']]) assert.throws(() => parseOptions(args));
  assert.equal(inputPath("'/Users/example/a b'"), resolve('/Users/example/a b'));
  assert.equal(inputPath('/Users/example/a\\ b'), resolve('/Users/example/a b'));
});

test('两个架构合并同名 DMG/ZIP，组件单独处理，不跟随目录链接', t => {
  const dir = temp(t);
  for (const arch of ['x64', 'arm64']) {
    const folder = join(dir, arch); mkdirSync(folder);
    for (const extension of ['zip', 'dmg', 'zip.blockmap']) writeFileSync(join(folder, `MobileWork-Setup-Mac-${arch}-MW-V1.0.1.${extension}`), '');
    writeFileSync(join(folder, `libreoffice-mac-${arch}-test.7z`), '');
    writeFileSync(join(folder, `libreoffice-mac-${arch}-test.meta`), 'version');
  }
  symlinkSync(dir, join(dir, 'cycle'), 'junction');
  const packages = discoverPackages([dir]);
  assert.equal(packages.length, 4);
  assert.ok(packages.filter(item => item.kind === 'app').every(item => item.source.endsWith('.zip') && item.dmg));
  assert.equal(discoverPackages([dir, join(dir, 'x64/MobileWork-Setup-Mac-x64-MW-V1.0.1.zip')]).length, 4);
  const duplicate = join(dir, 'duplicate'); mkdirSync(duplicate);
  writeFileSync(join(duplicate, 'MobileWork-Setup-Mac-x64-MW-V1.0.1.zip'), '');
  assert.throws(() => discoverPackages([dir]), /重复产物/);
});

test('按目录扫描识别新安装包名，Actions 外层包和组件包继续可识别', t => {
  const dir = temp(t);
  for (const name of ['MobileWork-Setup-Mac-arm64-MW-V1.0.1.dmg', 'MobileWork-UAT-Setup-Mac-x64-MW-V1.0.1.zip', 'mobilework-prod-mac-x64-unsigned.zip', 'mobilework-prod-components-mac-arm64-unsigned.zip']) {
    writeFileSync(join(dir, name), '');
  }
  writeFileSync(join(dir, 'MobileWork-setup-mac-x64-MW-V1.0.1.zip.txt'), '');
  const packages = discoverPackages([dir]);
  assert.deepEqual(packages.map(item => item.arch).sort(), ['arm64', 'arm64', 'x64', 'x64']);
  assert.equal(packages.filter(item => item.kind === 'component-artifact').length, 1);
});

test('缺少组件版本文件时提前失败', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'libreoffice-mac-x64-test.7z'), '');
  assert.throws(() => discoverPackages([dir]), /版本文件/);
});

test('钥匙串公证复用 Accepted 判据，多个 app 都 staple，纯二进制归档不 staple', async () => {
  for (const targets of [[], ['one.app', 'two.app']]) {
    const calls = []; const submitted = [];
    const result = await notarizeMacAppBundle({
      notaryZipPath: 'payload.zip', keychainProfile: 'enterprise', credentialsKeychain: '/path/login.keychain-db', stapleTargets: targets,
      onSubmitted: id => submitted.push(id), log: () => {},
      spawnImpl: (cmd, args) => {
        calls.push(args);
        return { status: 0, stdout: args.includes('submit') ? `id: ${uuid}` : 'status: Accepted', stderr: '' };
      },
    });
    assert.equal(result.status, 'Accepted');
    assert.deepEqual(submitted, [uuid]);
    assert.equal(calls.filter(args => args.includes('staple')).length, targets.length);
    assert.ok(calls.filter(args => args.includes('notarytool')).every(args => args.includes('--keychain-profile') && !args.includes('--key') && !args.includes('--password')));
  }
});

test('Apple 返回 Invalid 即使退出码为 0 也失败，超时仍记录提交 ID', async () => {
  let stapled = false;
  await assert.rejects(() => notarizeMacAppBundle({
    notaryZipPath: 'app.zip', keychainProfile: 'enterprise', stapleTargets: ['app.app'], log: () => {},
    spawnImpl: (cmd, args) => {
      if (args.includes('stapler')) stapled = true;
      return { status: 0, stdout: args.includes('submit') ? `id: ${uuid}` : 'status: Invalid', stderr: '' };
    },
  }), /Invalid/);
  assert.equal(stapled, false);
  const submitted = [];
  await assert.rejects(() => notarizeMacAppBundle({
    notaryZipPath: 'app.zip', keychainProfile: 'enterprise', timeout: '60m', onSubmitted: id => submitted.push(id),
    spawnImpl: () => ({ status: 1, stdout: `id: ${uuid}`, stderr: 'timeout' }),
  }), /timeout/);
  assert.deepEqual(submitted, [uuid]);
});

test('密码错误与证书类型不符均清理临时钥匙串，成功清理幂等', t => {
  for (const mode of ['password', 'wrong-kind', 'valid']) {
    const root = temp(t); const dir = join(root, 'keychain'); mkdirSync(dir);
    const calls = [];
    const options = {
      platform: 'darwin', env: { CSC_LINK: 'fake', CSC_KEY_PASSWORD: 'do-not-log' }, mkTempDir: () => dir,
      decodeLink: () => Buffer.from('test certificate'), identityFilter: item => item.name.startsWith('Developer ID Application:'),
      listFromKeychain: () => [{ hash: 'A'.repeat(40), name: mode === 'wrong-kind' ? 'Apple Distribution: Example' : 'Developer ID Application: Example' }],
      exec: (cmd, args) => {
        calls.push(args);
        return { status: mode === 'password' && args[0] === 'import' ? 1 : 0, stdout: args[0] === 'list-keychains' ? '"/original/login.keychain-db"' : '', stderr: '导入失败' };
      },
    };
    if (mode === 'valid') {
      const signing = prepareSigningKeychain(options); signing.cleanup(); signing.cleanup();
    } else assert.throws(() => prepareSigningKeychain(options));
    assert.equal(calls.filter(args => args[0] === 'delete-keychain').length, 1);
    assert.equal(existsSync(dir), false);
    const search = calls.find(args => args[0] === 'list-keychains' && args.includes('-s'));
    if (search) assert.ok(search.includes('/original/login.keychain-db'));
  }
});

test('实际 Mach-O：无执行位的代码入签，越界链接拒绝', { skip: process.platform !== 'darwin' }, t => {
  const dir = temp(t);
  copyFileSync('/usr/bin/true', join(dir, 'native.so'));
  chmodSync(join(dir, 'native.so'), 0o644);
  writeFileSync(join(dir, 'readme'), 'text');
  assert.equal(inventoryCode(dir).files.length, 1);
  const broken = join(dir, 'broken.so');
  writeFileSync(broken, Buffer.from('cffaedfe00000000', 'hex'));
  assert.throws(() => inventoryCode(dir), /不能静默|不允许静默/);
  rmSync(broken);
  symlinkSync('/usr/bin/true', join(dir, 'outside'));
  assert.throws(() => inventoryCode(dir), /越出/);
});

test('真实 ad-hoc 回归：展开归档签内层，重封装后重签外层，ZIP 哈希与 blockmap 重建', { skip: process.platform !== 'darwin' }, async t => {
  const dir = temp(t); const app = join(dir, 'Example.app');
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  const binary = join(app, 'Contents/MacOS/Example');
  run('/usr/bin/clang', ['-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }' });
  writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Example</string><key>CFBundleIdentifier</key><string>test.mobilework.signing</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1.0.1</string></dict></plist>`);
  const archiveRoot = join(app, 'Contents/Resources/sidecar-archives'); mkdirSync(archiveRoot, { recursive: true });
  const runtime = join(dir, 'runtime'); mkdirSync(runtime); copyFileSync(binary, join(runtime, 'node'));
  const sourceArchive = join(archiveRoot, 'node.tar.gz');
  createArchiveSync('tar.gz', sourceArchive, runtime);
  createArchiveSync('7z', join(archiveRoot, 'python.7z'), runtime);
  const sourceBytes = readFileSync(sourceArchive);
  const oldEntitlements = join(dir, 'old-entitlements.plist');
  writeFileSync(oldEntitlements, JSON.stringify({ 'com.apple.security.cs.allow-jit': false, 'com.apple.security.get-task-allow': true, 'com.apple.security.cs.disable-executable-page-protection': true }));
  run('/usr/bin/plutil', ['-convert', 'xml1', oldEntitlements]);
  run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', '--entitlements', oldEntitlements, app]);
  const prepared = preparePackage({ source: app, name: 'example', kind: 'app' }, join(dir, 'work'));
  const reseal = await signPrepared(prepared, { identities: ['-'], timestamp: 'none' });
  repackArchives(prepared);
  reseal();
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', prepared.app]);
  const xml = run('/usr/bin/codesign', ['-d', '--entitlements', ':-', prepared.app]);
  const entitlements = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml }));
  assert.equal(entitlements['com.apple.security.cs.allow-jit'], true, '同名权限以发布配置为准');
  assert.equal(entitlements['com.apple.security.cs.disable-executable-page-protection'], true, '保留组件的额外能力');
  assert.equal(entitlements['com.apple.security.get-task-allow'], undefined, '发布时移除调试权限');
  assert.equal(prepared.archives.length, 2);
  for (const [index, archive] of prepared.archives.entries()) {
    const extracted = join(dir, `verified-${index}`); mkdirSync(extracted);
    extractArchiveSync(archive.format, archive.archive, extracted);
    run('/usr/bin/codesign', ['--verify', '--strict', join(extracted, 'node')]);
  }
  assert.deepEqual(readFileSync(sourceArchive), sourceBytes, '原始包不得改变');
  const zip = join(dir, 'example.zip');
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', prepared.app, zip]);
  const hashes = await writeArtifactMetadata(dir, [zip], '1.0.1');
  const metadata = YAML.parse(readFileSync(join(dir, 'latest-mac.yml'), 'utf8'));
  assert.equal(metadata.sha512, createHash('sha512').update(readFileSync(zip)).digest('base64'));
  assert.equal(hashes[0].sha256, createHash('sha256').update(readFileSync(zip)).digest('hex'));
  assert.ok(existsSync(`${zip}.blockmap`));
});


test('三个交互选项准确筛选应用和组件；缺少所选架构时阻止误报双架构成功', async () => {
  const packages = ['x64', 'arm64'].flatMap(arch => ['app', 'component'].map(kind => ({ arch, kind, name: `${arch}-${kind}` })));
  for (const [answer, expected, count] of [['1', 'x64', 2], ['2', 'arm64', 2], ['3', 'both', 4]]) {
    const arch = await chooseArchitecture(packages, async () => answer);
    assert.equal(arch, expected);
    const selected = selectPackages(packages, arch);
    assert.equal(selected.length, count);
    assert.ok(selected.every(item => arch === 'both' || item.arch === arch));
  }
  assert.throws(() => selectPackages(packages.filter(item => item.arch === 'arm64'), 'both'), /没有 x64/);
  assert.throws(() => selectPackages([{ name: 'unknown' }], 'arm64'), /无法判断/);
  await assert.rejects(() => chooseArchitecture(packages, async () => '4'), /请选择/);
  assert.equal(await chooseArchitecture(packages.filter(item => item.arch === 'arm64'), async (_label, { fallback }) => fallback), 'arm64');
  for (const args of [['--arch', 'ia32'], ['--jobs', '0'], ['--jobs', '2.5'], ['--jobs', '5']]) assert.throws(() => parseOptions(args));
  assert.equal(parseOptions(['--arch', 'x64']).jobs, 4);
  assert.equal(parseOptions(['--jobs', '1']).jobs, 1);
  assert.equal(inputPath('/Users/example/中文\\ 证书\\(正式\\).p12'), resolve('/Users/example/中文 证书(正式).p12'));
});

test('公证确实重叠执行且不超过并发数，同包仍等待 Accepted 后才 staple', async () => {
  let active = 0, maximum = 0;
  const events = [];
  await processPackages([0, 1, 2, 3].map(name => ({ name })), 2, async ({ name }) => {
    await notarizeMacAppBundle({ notaryZipPath: `${name}.zip`, keychainProfile: 'test', stapleTargets: [`${name}.app`], log: () => {},
      spawnImpl: async (_command, args) => {
        events.push(`${name}:${args[1]}`);
        if (args[1] === 'submit') {
          active++; maximum = Math.max(maximum, active);
          await new Promise(resolve => setTimeout(resolve, 15));
          active--;
          return { status: 0, stdout: `id: ${uuid}` };
        }
        return { status: 0, stdout: 'status: Accepted' };
      },
    });
  });
  assert.equal(maximum, 2);
  assert.equal(active, 0);
  for (let name = 0; name < 4; name++) assert.deepEqual(events.filter(event => event.startsWith(`${name}:`)), ['submit', 'wait', 'info', 'staple', 'validate'].map(step => `${name}:${step}`));
});

test('一包失败仍等待其他在途任务完成才返回，取消后不再启动排队包', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const completed = [];
  let settled = false;
  const run = processPackages([{ name: 'bad' }, { name: 'waiting' }, { name: 'last' }], 2, async ({ name }) => {
    if (name === 'bad') throw new Error('Invalid');
    if (name === 'waiting') await gate;
    completed.push(name);
  });
  const rejection = assert.rejects(run, /bad：Invalid/).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release(); await rejection;
  assert.deepEqual(completed.sort(), ['last', 'waiting']);
  const controller = new AbortController();
  const started = [];
  await assert.rejects(() => processPackages([{ name: 'one' }, { name: 'two' }], 1, async ({ name }) => {
    started.push(name); controller.abort();
  }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(started, ['one']);
});

test('异步 Apple 命令在等待结束前保存提交 ID，取消后等待子进程退出', async () => {
  const controller = new AbortController();
  let observed = false;
  const result = await runNotaryCommand(process.execPath, ['-e', `process.stdout.write('id: ${uuid}\\n'); setTimeout(() => {}, 30000);`], {
    signal: controller.signal,
    onOutput: output => { if (output.includes(uuid)) { observed = true; controller.abort(); } },
  });
  assert.equal(observed, true);
  assert.equal(result.error?.name, 'AbortError');
  assert.notEqual(result.status, 0);
});

test('非 macOS 的 afterSign 直接返回，不调用签名或 Apple 工具', async () => {
  const afterSign = require('./scripts/electron-after-sign.cjs');
  for (const electronPlatformName of ['win32', 'linux']) await afterSign({ electronPlatformName });
});

test('Actions 外层 ZIP 解出 DMG、保留内部发布名及布局，重封装后签名仍有效', { skip: process.platform !== 'darwin' }, async t => {
  const dir = temp(t), layout = join(dir, 'layout'), app = join(layout, 'Example.app');
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  run('/usr/bin/clang', ['-x', 'c', '-', '-o', join(app, 'Contents/MacOS/Example')], { input: 'int main(void) { return 0; }' });
  writeFileSync(join(app, 'Contents/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Example</string><key>CFBundleIdentifier</key><string>test.mobilework.zip</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  writeFileSync(join(layout, '.layout-test'), 'original layout');
  symlinkSync('/Applications', join(layout, 'Applications'));
  const archiveDir = join(dir, 'artifact'); mkdirSync(archiveDir);
  const name = `MobileWork-Setup-Mac-${process.arch}-MW-V1.0.1`;
  run('/usr/bin/hdiutil', ['create', '-srcfolder', layout, '-volname', '测试安装窗口', '-format', 'UDZO', join(archiveDir, `${name}.dmg`)]);
  const zip = join(dir, `mobilework-prod-mac-${process.arch}-unsigned.zip`);
  run('/usr/bin/ditto', ['-c', '-k', archiveDir, zip]);
  const prepared = preparePackage(discoverPackages([zip])[0], join(dir, 'work'));
  assert.equal(prepared.item.name, name);
  assert.equal(prepared.arch, process.arch);
  const reseal = await signPrepared(prepared, { identities: ['-'], timestamp: 'none' });
  reseal();
  const dmg = join(dir, 'result.dmg');
  await createDmg(prepared, dmg);
  run('/usr/bin/hdiutil', ['verify', dmg]);
  withMountedDmg(dmg, join(dir, 'check'), mount => {
    assert.equal(readFileSync(join(mount, '.layout-test'), 'utf8'), 'original layout');
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(mount, 'Example.app')]);
  });
  const componentFiles = join(dir, 'component-files'), payload = join(dir, 'component-payload');
  mkdirSync(componentFiles); mkdirSync(payload);
  cpSync(app, join(payload, 'Example.app'), { recursive: true });
  const componentName = `libreoffice-mac-${process.arch}-test`;
  createArchiveSync('7z', join(componentFiles, `${componentName}.7z`), payload);
  writeFileSync(join(componentFiles, `${componentName}.meta`), 'test-version');
  const componentZip = join(dir, `mobilework-prod-components-mac-${process.arch}-unsigned.zip`);
  run('/usr/bin/ditto', ['-c', '-k', componentFiles, componentZip]);
  const component = preparePackage(discoverPackages([componentZip])[0], join(dir, 'component-work'));
  assert.equal(component.item.kind, 'component');
  assert.equal(component.item.name, `${componentName}.7z`);
  assert.equal(readFileSync(component.item.meta, 'utf8'), 'test-version');

});

test('默认四并发让两份主应用和两份 LibreOffice 都先启动，仍等待所有任务结束', async () => {
  const packages = ['arm64 应用', 'x64 应用', 'arm64 LibreOffice', 'x64 LibreOffice'].map(name => ({ name }));
  const started = [], completed = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = processPackages(packages, parseOptions([]).jobs, async ({ name }) => {
    started.push(name); await gate; completed.push(name);
  });
  assert.deepEqual(started, packages.map(item => item.name));
  assert.equal(completed.length, 0);
  release(); await pending;
  assert.equal(completed.length, 4);
});

test('扫描 Downloads 类目录时跳过历史签名目录，避免重复发现输入', t => {
  const dir = temp(t), old = join(dir, 'MW-V1.0.1-20261104183000'); mkdirSync(old);
  const name = 'MobileWork-Setup-Mac-arm64-MW-V1.0.1.dmg';
  writeFileSync(join(dir, name), 'unsigned'); writeFileSync(join(old, name), 'signed');
  writeFileSync(join(old, 'signing-report.json'), '{}');
  assert.deepEqual(discoverPackages([dir]).map(item => item.source), [join(dir, name)]);
});

test('目录版本来自所选包及 Actions 内层包，混合和未知版本不冒用仓库版本', t => {
  const dir = temp(t);
  const app = { kind: 'app', name: 'MobileWork-Setup-Mac-arm64-MW-V0.8.9', source: join(dir, 'app.dmg') };
  assert.equal(inferOutputVersion([app]), 'MW-V0.8.9');
  const action = { kind: 'app', name: 'mobilework-prod-mac-arm64-unsigned', source: join(dir, 'action.zip') };
  assert.equal(inferOutputVersion([action], { zipEntries: () => 'folder/MobileWork-Setup-Mac-arm64-MW-V0.7.6.dmg\r\n' }), 'MW-V0.7.6');
  assert.equal(inferOutputVersion([app, { ...app, name: 'MobileWork-Setup-Mac-x64-MW-V1.0.1' }]), null);
  assert.equal(inferOutputVersion([{ ...app, name: 'custom' }]), null);
  assert.equal(inferOutputVersion([app, { ...app, name: 'custom' }]), null);
  assert.equal(inferOutputVersion([action], { zipEntries: () => 'Resources/MW-V9.9.9.png' }), null);
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify({ productVersion: 'MW-V0.6.5' }));
  assert.equal(inferOutputVersion([{ kind: 'component', source: join(dir, 'libreoffice.7z'), name: 'libreoffice' }]), 'MW-V0.6.5');
});

test('默认 Downloads 版本目录使用本机时间，年月日时分秒固定十四位', t => {
  const home = temp(t), now = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(defaultOutputDirectory('MW-V1.0.1', { home, now }), join(home, 'Downloads', 'MW-V1.0.1-20260102030405'));
  for (const version of ['', '../escape', 'v1/name', 'v1\nname']) assert.throws(() => defaultOutputDirectory(version, { home, now }));
});

test('交互确认输出目录可回车接受或改中文空格路径，--out 使用精确目录且不再询问', async t => {
  const home = temp(t), now = new Date(2026, 10, 4, 18, 30, 0);
  const packages = [{ kind: 'app', name: 'MobileWork-Setup-Mac-arm64-MW-V1.0.1', source: join(home, 'input.dmg') }];
  const base = { packages, interactive: true, pathFromInput: inputPath, naming: { home, now } };
  let calls = 0;
  const chosen = await chooseOutputDirectory({ ...base, ask: async (label, { fallback }) => {
    calls++; assert.match(label, /输出目录/); return fallback;
  } });
  assert.equal(calls, 1); assert.equal(chosen, join(home, 'Downloads/MW-V1.0.1-20261104183000'));
  const custom = join(home, '正式 签名');
  assert.equal(await chooseOutputDirectory({ ...base, ask: async () => `'${custom}'` }), custom);
  assert.equal(await chooseOutputDirectory({ ...base, out: `'${custom}'`, ask: () => assert.fail('不能再询问') }), custom);
  assert.equal(await chooseOutputDirectory({ ...base, interactive: false, ask: () => assert.fail('非交互不能询问') }), chosen);
  await assert.rejects(chooseOutputDirectory({ ...base, interactive: false, packages: [{ ...packages[0], name: 'unknown' }] }), /--out/);
});

test('输出目录独占创建，已有目录、已有文件和符号链接均不覆盖', t => {
  const dir = temp(t), output = join(dir, 'parent/new-run');
  createOutputDirectory(output); assert.ok(existsSync(output));
  writeFileSync(join(output, 'keep'), 'original');
  assert.throws(() => createOutputDirectory(output), /已存在/);
  assert.equal(readFileSync(join(output, 'keep'), 'utf8'), 'original');
  assert.throws(() => createOutputDirectory(join(output, 'keep')), /已存在/);
  const link = join(dir, 'symlink'); symlinkSync(output, link, 'junction');
  assert.throws(() => createOutputDirectory(link), /已存在/);
});
