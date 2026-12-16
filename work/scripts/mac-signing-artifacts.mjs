import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createArchiveSync, extractArchiveSync } from '../apps/desktop/electron/mobilework/archive-7z.mjs';
import { resolveArchiveParams } from '../apps/desktop/electron/mobilework/archive-format.mjs';
import { fileSha256 } from '../apps/desktop/scripts/ripgrep-sidecar.mjs';

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const YAML = require('yaml');
const { signAsync } = require('@electron/osx-sign');
const builderRequire = createRequire(require.resolve('electron-builder'));
const { executeAppBuilderAsJson } = builderRequire('app-builder-lib/out/util/appBuilder.js');
const convertDmg = require('./scripts/electron-ulmo-artifacts.cjs');
const { verifyComputerUseHelper } = require('./scripts/electron-after-sign.cjs');
export const desktopRoot = fileURLToPath(new URL('../apps/desktop', import.meta.url));
const config = YAML.parse(readFileSync(join(desktopRoot, 'electron-builder.yml'), 'utf8'));

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.error) throw new Error(`${command} 无法运行：${result.error.code}`);
  if (result.status !== 0) throw new Error(`${command} 失败（${result.status}）：${result.stderr || result.stdout}`);
  return result.stdout;
}

export function archiveFormat(path) {
  if (path.endsWith('.tar.gz')) return 'tar.gz';
  if (path.endsWith('.7z')) return '7z';
  if (path.endsWith('.xz')) return 'xz';
  return null;
}

export function discoverPackages(inputs, { excludeRoots = [] } = {}) {
  const groups = new Map();
  const components = new Map();
  function visit(path, explicit = false) {
    if (excludeRoots.some(root => path === root || path.startsWith(root + sep))) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return;
    const name = basename(path);
    if (name.endsWith('.app') && stat.isDirectory()) {
      if (explicit) groups.set(path, { source: path, name: name.slice(0, -4), kind: 'app', arch: appArchitecture(path) });
      return;
    }
    if (stat.isDirectory()) {
      // Downloads 同时包含下载包和历史签名结果，不能把输出再次作为本次输入。
      if (existsSync(join(path, 'signing-report.json'))) return;
      for (const entry of readdirSync(path).sort()) {
        if (!entry.startsWith('.')) visit(join(path, entry));
      }
      return;
    }
    const app = name.match(/^((?:mobilework.*-mac|.+-Setup-Mac)-(x64|arm64)-.+)\.(zip|dmg)$/);
    if (app || (explicit && /\.(zip|dmg)$/.test(name))) {
      const base = name.replace(/\.(zip|dmg)$/, '');
      const key = join(dirname(path), base);
      const group = groups.get(key) ?? { name: base, arch: app?.[2], kind: name.includes('-components-mac-') ? 'component-artifact' : 'app' };
      group[path.endsWith('.zip') ? 'zip' : 'dmg'] = path;
      group.source = group.zip ?? group.dmg;
      groups.set(key, group);
    } else if (/^libreoffice-mac-(x64|arm64)-/.test(name) && archiveFormat(name)) {
      const format = archiveFormat(name);
      const meta = path.slice(0, -(format.length + 1)) + '.meta';
      if (!existsSync(meta)) throw new Error(`LibreOffice 缺少配套版本文件：${meta}`);
      components.set(path, { kind: 'component', name, source: path, meta, arch: name.match(/-mac-(x64|arm64)-/)[1] });
    }
  }
  for (const input of inputs) visit(realpathSync(input), true);
  const result = [...groups.values(), ...components.values()];
  if (!result.length) throw new Error('未找到 macOS 安装包。请选择包含 x64、arm64 DMG/ZIP 和组件包的目录。');
  const names = new Set();
  for (const item of result) {
    if (names.has(item.name)) throw new Error(`发现重复产物 ${item.name}；请只选择同一次构建。`);
    names.add(item.name);
  }
  return result;
}

const machMagic = new Set(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);
export function inventoryCode(root) {
  const files = [];
  const bundles = [];
  function visit(path) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = resolve(dirname(path), readlinkSync(path));
      if (target !== root && !target.startsWith(root + sep)) throw new Error(`应用内链接越出处理目录：${path}`);
      return;
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name));
      if (/\.(app|framework|xpc|bundle)$/.test(path) && (
        existsSync(join(path, 'Contents/Info.plist')) || path.endsWith('.framework')
      )) bundles.push(path);
    } else if (stat.isFile() && stat.size >= 4) {
      const fd = openSync(path, 'r');
      const header = Buffer.alloc(4);
      try { readSync(fd, header, 0, 4, 0); } finally { closeSync(fd); }
      if (machMagic.has(header.toString('hex'))) {
        // Java class 与 fat Mach-O 共用 magic；交给 lipo 区分，不能把 class 当代码签名。
        const macho = spawnSync('/usr/bin/lipo', ['-archs', path], { encoding: 'utf8' });
        if (macho.error) throw macho.error;
        if (macho.status === 0) files.push(path);
        else if (header.toString('hex') !== 'cafebabe' || !run('/usr/bin/file', ['-b', path]).includes('Java class data')) {
          throw new Error(`无法识别 Mach-O，不允许静默漏签：${path}`);
        }
      }
    }
  }
  visit(root);
  return { files, bundles, all: [...files, ...bundles] };
}

function oneApp(dir) {
  const apps = readdirSync(dir).filter(name => name.endsWith('.app') && lstatSync(join(dir, name)).isDirectory());
  if (apps.length !== 1) throw new Error(`应有且只有一个顶层 .app：${dir}（发现 ${apps.length} 个）`);
  return join(dir, apps[0]);
}

export function withMountedDmg(dmg, mount, action) {
  mkdirSync(mount, { recursive: true });
  run('/usr/bin/hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-mountpoint', mount]);
  try { return action(mount); }
  finally { run('/usr/bin/hdiutil', ['detach', mount]); }
}

export function appArchitecture(app) {
  const executable = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', join(app, 'Contents/Info.plist')]).trim();
  if (basename(executable) !== executable) throw new Error('CFBundleExecutable 不能包含路径');
  const architectures = run('/usr/bin/lipo', ['-archs', join(app, 'Contents/MacOS', executable)]).trim().split(/\s+/);
  const arch = architectures.length === 1 && ({ x86_64: 'x64', arm64: 'arm64' })[architectures[0]];
  if (!arch) throw new Error(`只接受独立的 x64 或 arm64 包：${app}（${architectures.join(', ')}）`);
  return arch;
}

export function preparePackage(item, work, depth = 0) {
  mkdirSync(work, { recursive: true });
  const unpack = join(work, 'unpacked');
  mkdirSync(unpack);
  if (item.kind === 'component') {
    extractArchiveSync(archiveFormat(item.source), item.source, unpack);
  } else if (item.zip || item.source.endsWith('.zip')) {
    run('/usr/bin/ditto', ['-x', '-k', item.source, unpack]);
    if (!readdirSync(unpack).some(name => name.endsWith('.app'))) {
      // Actions 下载的 artifact ZIP 通常包着 DMG；组件 artifact 则包着 7z 与 meta。
      if (depth !== 0) throw new Error('ZIP 嵌套超过一层，请先解压到同一个目录');
      const artifacts = discoverPackages([unpack]);
      if (artifacts.length !== 1) throw new Error('ZIP 内含多个发布包，请先解压后选择其父目录');
      const prepared = preparePackage(artifacts[0], join(work, 'artifact'), depth + 1);
      if (item.arch && item.arch !== prepared.arch) throw new Error(`包名与实际架构不符：${item.name}（${prepared.arch}）`);
      return prepared;
    }
  } else if (item.source.endsWith('.dmg')) {
    withMountedDmg(item.source, join(work, 'mount'), mount => {
      const app = oneApp(mount);
      run('/usr/bin/ditto', [app, join(unpack, basename(app))]);
    });
  } else {
    run('/usr/bin/ditto', [item.source, join(unpack, basename(item.source))]);
  }
  const app = oneApp(unpack);
  const arch = appArchitecture(app);
  if (item.arch && item.arch !== arch) throw new Error(`包名与实际架构不符：${item.name}（${arch}）`);
  const payloadRoot = join(work, 'payloads');
  mkdirSync(payloadRoot);
  const archives = [];
  if (item.kind === 'app') {
    for (const directory of ['sidecar-archives', 'resource-archives']) {
      const folder = join(app, 'Contents/Resources', directory);
      if (!existsSync(folder)) continue;
      for (const name of readdirSync(folder).sort()) {
        const format = archiveFormat(name);
        if (!format) continue;
        const archive = join(folder, name);
        const unpacked = join(payloadRoot, directory, name);
        mkdirSync(unpacked, { recursive: true });
        extractArchiveSync(format, archive, unpacked);
        const code = inventoryCode(unpacked);
        archives.push({ archive, unpacked, format, code, component: name.slice(0, -(format.length + 1)) });
      }
    }
  }
  return { item, work, unpack, app, arch, payloadRoot, archives, code: inventoryCode(app) };
}

function entitlementsFor(path, directory, app) {
  const configured = path === app ? config.mac.entitlements : config.mac.entitlementsInherit ?? config.mac.entitlements;
  const base = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(desktopRoot, configured)]));
  const existing = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', path], { encoding: 'utf8' });
  if (existing.stdout?.includes('<plist')) {
    // 保留额外能力，但同名键仍以当前发布配置为准。
    const prior = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: existing.stdout }));
    for (const [key, value] of Object.entries(prior)) if (!(key in base)) base[key] = value;
  }
  delete base['com.apple.security.get-task-allow'];
  const target = join(directory, `${createHash('sha256').update(JSON.stringify(base)).digest('hex')}.plist`);
  if (!existsSync(target)) {
    writeFileSync(target, JSON.stringify(base));
    run('/usr/bin/plutil', ['-convert', 'xml1', target]);
  }
  return target;
}

export async function signPrepared(prepared, signing) {
  const { app, work, code, archives } = prepared;
  if (config.mac.hardenedRuntime !== true) throw new Error('公证要求 electron-builder.yml 启用 mac.hardenedRuntime');
  const entitlementsDir = join(work, 'entitlements');
  mkdirSync(entitlementsDir);
  const codePaths = new Set([...code.all, ...archives.flatMap(archive => archive.code.all)]);
  const entitlementPaths = new Map([...codePaths].map(path => [path, entitlementsFor(path, entitlementsDir, app)]));
  await signAsync({
    app, platform: 'darwin', identity: signing.identities[0], keychain: signing.keychainFile,
    identityValidation: false, preAutoEntitlements: false, preEmbedProvisioningProfile: false,
    // 压缩包必须先展开；复用应用签名器的内到外排序，额外覆盖归档内代码与 xpc/bundle。
    binaries: [...archives.flatMap(archive => archive.code.all), ...code.bundles.filter(path => /\.(xpc|bundle)$/.test(path))],
    ignore: path => !codePaths.has(path),
    optionsForFile: path => ({ hardenedRuntime: config.mac.hardenedRuntime, entitlements: entitlementPaths.get(path), timestamp: signing.timestamp }),
  });
  for (const path of codePaths) run('/usr/bin/codesign', ['--verify', '--strict', path]);
  if (prepared.item.kind === 'app' && /^mobilework/i.test(basename(app))) {
    verifyComputerUseHelper(app, signing.identities[0] !== '-');
  }
  return () => {
    // 归档重封装后仅重签外层；此时不能再改内层代码与已附加的公证票据。
    run('/usr/bin/codesign', ['--force', '--sign', signing.identities[0], ...(signing.keychainFile ? ['--keychain', signing.keychainFile] : []),
      '--options', 'runtime', signing.timestamp ? `--timestamp=${signing.timestamp}` : '--timestamp', '--entitlements', entitlementPaths.get(app), app]);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  };
}

export function signingInventory(prepared) {
  const describe = (code, root) => ({ files: code.files.map(path => relative(root, path)), bundles: code.bundles.map(path => relative(root, path) || '.') });
  return { app: describe(prepared.code, prepared.app), archives: prepared.archives.map(archive => ({ name: relative(prepared.app, archive.archive), ...describe(archive.code, archive.unpacked) })) };
}

export function repackArchives(prepared) {
  for (const archive of prepared.archives) {
    if (archive.code.files.length === 0) continue;
    const format = archive.format === 'xz' ? '7z' : archive.format;
    const params = archive.format === 'xz' ? ['-txz', '-mx=9'] : resolveArchiveParams(archive.component, { platform: 'darwin', env: {} });
    createArchiveSync(format, archive.archive, archive.unpacked, { cleanBytecodeCaches: false, params });
  }
}

export async function createDmg(prepared, output) {
  const { item, app, work } = prepared;
  const layout = join(work, 'dmg-layout');
  let volume = basename(app, '.app');
  if (item.dmg) {
    withMountedDmg(item.dmg, join(work, 'dmg-mount'), mount => {
      if (basename(oneApp(mount)) !== basename(app)) throw new Error('DMG 与 ZIP 中的应用名称不一致');
      const info = run('/usr/sbin/diskutil', ['info', '-plist', mount]);
      volume = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: info })).VolumeName;
      run('/usr/bin/ditto', [mount, layout]);
    });
    rmSync(join(layout, basename(app)), { recursive: true });
  } else {
    mkdirSync(layout);
    symlinkSync('/Applications', join(layout, 'Applications'));
  }
  run('/usr/bin/ditto', [app, join(layout, basename(app))]);
  run('/usr/bin/hdiutil', ['create', '-srcfolder', layout, '-volname', volume, '-format', config.dmg.format, output]);
  await convertDmg({ artifactPaths: [output] });
}

export async function writeArtifactMetadata(directory, artifacts, version) {
  const files = [...artifacts];
  const zip = artifacts.find(file => file.endsWith('.zip'));
  if (zip) {
    const info = await executeAppBuilderAsJson(['blockmap', '--input', zip, '--output', `${zip}.blockmap`]);
    writeFileSync(join(directory, 'latest-mac.yml'), YAML.stringify({ version, files: [{ url: basename(zip), sha512: info.sha512, size: info.size }], path: basename(zip), sha512: info.sha512, releaseDate: new Date().toISOString() }));
    files.push(`${zip}.blockmap`, join(directory, 'latest-mac.yml'));
  }
  const hashes = [];
  for (const file of files) hashes.push({ file: basename(file), size: statSync(file).size, sha256: await fileSha256(file) });
  writeFileSync(join(directory, 'SHA256SUMS'), hashes.map(item => `${item.sha256}  ${item.file}`).join('\n') + '\n');
  return hashes;
}
