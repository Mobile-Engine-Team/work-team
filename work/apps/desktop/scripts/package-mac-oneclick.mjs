#!/usr/bin/env node
// 架构隔离的本地发布：配置与命令直接读取工作流，源码快照不共享原生依赖和构建缓存。
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path, { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { parse } from 'yaml';
import { applyMacUnsignedEnvironment } from './mac-unsigned.mjs';
import { fileSha256 as hashFile } from './ripgrep-sidecar.mjs';
export { fileSha256 as hashFile } from './ripgrep-sidecar.mjs';
import { applyPackageEnvDefaults } from './package-electron-args.mjs';

const root = resolve(import.meta.dirname, '../../..');
export function workflowEnvironment(source, context) {
  return Object.fromEntries(Object.entries(source).map(([key, raw]) => {
    const match = /^\$\{\{\s*([\w.]+)(\s+&& '1' \|\| '0')?\s*\}\}$/.exec(raw);
    if (!match) {
      if (raw.includes('${{')) throw new Error(`本地构建尚不支持工作流表达式：${key}`);
      return [key, raw];
    }
    const value = match[1].split('.').reduce((current, part) => current?.[part], context);
    if (value === undefined) throw new Error(`缺少工作流配置：${match[1]}`);
    return [key, match[2] ? (value ? '1' : '0') : String(value)];
  }));
}

export function parseLocalOptions(args, definitions) {
  const inputs = Object.fromEntries(Object.entries(definitions).map(([key, value]) => [key, value.default]));
  let arch = 'both';
  let explicitEnv = false;
  let force = false;
  for (const arg of args) {
    if (['prod', 'uat', 'both'].includes(arg)) { inputs.build_env = arg; explicitEnv = true; }
    else if (arg === '--force') force = true;
    else if (arg.startsWith('--arch=')) arch = arg.slice(7);
    else if (arg === '--cdp') inputs.enable_cdp = '1';
    else if (arg === '--no-cdp') inputs.enable_cdp = '0';
    else if (arg === '--disable-devtools') inputs.disable_devtools = '1';
    else if (arg === '--keep-devtools') inputs.disable_devtools = '0';
    else if (arg.startsWith('--input=')) {
      const pair = arg.slice(8); const index = pair.indexOf('=');
      const key = pair.slice(0, index); let value = pair.slice(index + 1);
      if (!/^(mw_|vite_mobilework_|obfuscate$)/.test(key) || !definitions[key]) throw new Error(`不支持的构建选项：${key}`);
      const def = definitions[key];
      if (def.type === 'boolean') {
        if (!['true', 'false'].includes(value)) throw new Error(`${key} 必须是 true 或 false`);
        value = value === 'true';
      } else if (!def.options.includes(value)) throw new Error(`${key} 取值无效`);
      inputs[key] = value;
    } else throw new Error(`未知参数：${arg}`);
  }
  if (!['both', 'x64', 'arm64'].includes(arch)) throw new Error('架构必须是 both、x64 或 arm64');
  return { inputs, force, arches: arch === 'both' ? ['x64', 'arm64'] : [arch], explicitEnv };
}

function run(command, args, { cwd = root, env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败（${result.status}）${capture ? `：${result.stderr}` : ''}`);
  return result.stdout?.trim() ?? '';
}

export function snapshotFiles(repo) {
  return run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo, capture: true })
    .split('\0').filter(file => file && !file.startsWith('outputs/') && existsSync(join(repo, file)));
}
function copySnapshot(repo, destination, files) {
  mkdirSync(destination, { recursive: true });
  for (const file of files) {
    mkdirSync(dirname(join(destination, file)), { recursive: true });
    cpSync(join(repo, file), join(destination, file), { recursive: true, dereference: false, verbatimSymlinks: true });
  }
}
export function isArtifactCacheDirectory(directory, outputRoot, paths = path) {
  const relative = paths.relative(paths.resolve(outputRoot), paths.resolve(directory));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

export function validArtifactCache(entry, outputRoot) {
  if (!entry || !entry.files || !entry.directory) return false;
  const folder = resolve(entry.directory);
  if (!isArtifactCacheDirectory(folder, outputRoot)) return false;
  const names = Object.keys(entry.files);
  if (!names.some(name => name.endsWith('.dmg')) || !names.some(name => name.endsWith('.zip'))) return false;
  return names.every(name => !/[/\\]/.test(name) && existsSync(join(folder, name)) && hashFile(join(folder, name)) === entry.files[name]);
}

export function applyIsolatedDependencyCache(env, store) {
  // pnpm 11 读取 pnpm_config_*；npm_config_* 供依赖内部的兼容工具使用。
  for (const prefix of ['pnpm_config_', 'npm_config_']) {
    env[`${prefix}store_dir`] = store;
    env[`${prefix}side_effects_cache`] = 'false';
    env[`${prefix}package_import_method`] = 'copy';
  }
}

function download(url, file) {
  const partial = `${file}.partial`;
  run('curl', ['--fail', '--location', '--retry', '3', '--retry-all-errors', '--connect-timeout', '30', '--continue-at', '-', url, '-o', partial]);
  renameSync(partial, file);
}
function toolchain(arch, tools, bunVersion, pnpmCli) {
  const nodeVersion = process.versions.node;
  const directory = join(tools, arch);
  mkdirSync(directory, { recursive: true });
  const nodeHome = join(directory, `node-v${nodeVersion}-darwin-${arch}`);
  const node = arch === process.arch ? process.execPath : join(nodeHome, 'bin/node');
  if (!existsSync(node)) {
    const archive = join(directory, 'node.tar.gz');
    download(`https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-darwin-${arch}.tar.gz`, archive);
    run('tar', ['-xzf', archive, '-C', directory]);
  }
  const bunHome = join(directory, `bun-${bunVersion}`);
  const bunAsset = `bun-darwin-${arch}${arch === 'x64' ? '-baseline' : ''}`;
  let bun = join(bunHome, bunAsset, 'bun');
  const installed = spawnSync('bun', ['-e', 'console.log(JSON.stringify({arch:process.arch,version:Bun.version,path:process.execPath}))'], { encoding: 'utf8' });
  if (installed.status === 0) {
    const runtime = JSON.parse(installed.stdout);
    if (arch === 'arm64' && runtime.arch === arch && runtime.version === bunVersion) bun = runtime.path;
  }
  if (!existsSync(bun)) {
    mkdirSync(bunHome, { recursive: true });
    const archive = join(bunHome, 'bun.zip');
    download(`https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/${bunAsset}.zip`, archive);
    run('unzip', ['-oq', archive, '-d', bunHome]);
  }
  const env = { ...process.env, COREPACK_ENABLE_PROJECT_SPEC: '0', PATH: `${dirname(node)}:${dirname(bun)}:${process.env.PATH}`, MOBILEWORK_BUN_BIN: bun };
  for (const [command, args] of [[node, ['-p', 'process.arch']], [bun, ['-e', 'console.log(process.arch)']]]) {
    if (run(command, args, { env, capture: true }) !== arch) throw new Error(`${arch} 构建工具架构不正确`);
  }
  // pnpm 的 JS 入口由本架构 Node 执行；不允许 shim 转回全局 arm64 Node。
  const pnpmVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager.split('@')[1];
  if (run(node, [pnpmCli, '--version'], { env, capture: true }) !== pnpmVersion) throw new Error(`构建需要 pnpm ${pnpmVersion}`);
  return { node, env };
}

export function unsignedBuildEnvironment(base, inputs, buildEnv, workflow) {
  const env = { ...base, ...workflowEnvironment(workflow.env, { inputs }), CI: 'true',
    MOBILEWORK_MAC_UNSIGNED: '1' };
  // 不继承其他构建留下的架构、资源和功能选择；本次配置由工作流输入决定。
  for (const key of Object.keys(env)) {
    if (/^(GITHUB_|GH_TOKEN$|CSC_|APPLE_|TAURI_ENV_TARGET_TRIPLE$|CARGO_CFG_TARGET_TRIPLE$|TARGET$|RIPGREP_BIN$|UV_BIN$|npm_config_(arch|target_arch)$|MOBILEWORK_(DISABLE_DEVTOOLS|ENABLE_CDP|REUSE_SIDECARS|PRESET_MODEL)$)/.test(key)) delete env[key];
  }
  applyMacUnsignedEnvironment(env);
  applyPackageEnvDefaults(buildEnv, env);
  if (inputs.disable_devtools !== 'auto') env.MOBILEWORK_DISABLE_DEVTOOLS = inputs.disable_devtools;
  if (inputs.enable_cdp !== 'auto') env.MOBILEWORK_ENABLE_CDP = inputs.enable_cdp;
  return unsignedStepEnvironment(workflow.jobs.build.steps.find(step => step.name === 'Package Electron desktop'), env, inputs, buildEnv);
}

export function unsignedStepEnvironment(step, base, inputs, buildEnv) {
  const env = { ...base };
  const configuration = Object.fromEntries(Object.entries(step.env).filter(([key]) => !/^(CSC_|APPLE_|MACOS_NOTARIZE$)/.test(key)));
  Object.assign(env, workflowEnvironment(configuration, { inputs, matrix: {
    build_env: buildEnv, unsigned: true,
    disable_devtools: env.MOBILEWORK_DISABLE_DEVTOOLS, enable_cdp: env.MOBILEWORK_ENABLE_CDP,
  } }));
  applyMacUnsignedEnvironment(env);
  return env;
}

export function verifyMachOArchitecture(directory, arch) {
  const expected = arch === 'x64' ? 'x86_64' : 'arm64';
  let count = 0;
  function visit(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        const fd = openSync(file, 'r'); const header = Buffer.alloc(4);
        try { readSync(fd, header, 0, 4, 0); } finally { closeSync(fd); }
        if (!['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'bebafeca'].includes(header.toString('hex'))) continue;
        const arches = run('lipo', ['-archs', file], { capture: true }).split(' ');
        // bun-pty 的发布目录包含两种 dylib；terminal.ts 按 process.arch 选择。
        // 只允许其未选中的备选库，并要求实际选中的库存在且架构正确。
        const ptyLibrary = /\/node_modules\/bun-pty\/rust-pty\/target\/release\/librust_pty(?:_arm64)?\.dylib$/.test(file);
        const selectedPty = join(folder, arch === 'arm64' ? 'librust_pty_arm64.dylib' : 'librust_pty.dylib');
        const unusedPty = ptyLibrary && file !== selectedPty && existsSync(selectedPty)
          && run('lipo', ['-archs', selectedPty], { capture: true }).split(' ').includes(expected);
        // 当前发行配置共用 7zz；保留既有 x64 解压器的 Rosetta 兼容路径。
        const shared7z = arch === 'arm64' && file.endsWith('/7z/7zz-mac-x64');
        if (!arches.includes(expected) && !unusedPty && !shared7z) throw new Error(`混入其他架构的二进制：${file}（${arches.join(',')}）`);
        count++;
      }
    }
  }
  visit(directory);
  return count;
}

function verifyUnsignedApp(desktop, arch, env) {
  const dist = join(desktop, 'dist-electron');
  const folder = join(dist, arch === 'x64' ? 'mac' : 'mac-arm64');
  const apps = readdirSync(folder).filter(file => file.endsWith('.app'));
  if (apps.length !== 1) throw new Error('产物必须包含唯一的应用');
  const app = join(folder, apps[0]);
  const executable = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', join(app, 'Contents/Info.plist')], { capture: true });
  const binary = join(app, 'Contents/MacOS', executable);
  const expected = arch === 'x64' ? 'x86_64' : 'arm64';
  if (run('lipo', ['-archs', binary], { capture: true }) !== expected) throw new Error('应用架构不正确');
  const sign = spawnSync('codesign', ['-dvv', app], { encoding: 'utf8' });
  const unsigned = sign.status !== 0 && sign.stderr.includes('not signed');
  const linkerSigned = sign.status === 0 && sign.stderr.includes('Signature=adhoc') && !sign.stderr.includes('Authority=');
  if (!unsigned && !linkerSigned) throw new Error('应用仍带有开发者证书签名，或无法确认签名状态');
  const actual = run(binary, ['-p', 'process.arch'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, capture: true });
  if (actual !== arch) throw new Error('Electron 实际运行架构不正确');
  const binaryCount = verifyMachOArchitecture(app, arch) + verifyMachOArchitecture(join(desktop, 'resources/sidecars'), arch);
  const manifest = JSON.parse(readFileSync(join(desktop, 'resources/mobile-coder-runtime/manifest.json'), 'utf8'));
  if (manifest.arch !== arch) throw new Error('内置引擎架构不正确');
  console.log(`[验证通过] ${arch}：应用无开发者证书签名，Electron 可运行，引擎架构一致，${binaryCount} 个 Mach-O 架构校验通过`);
}

export async function main(args = process.argv.slice(2)) {
  if (process.platform !== 'darwin') throw new Error('请在 macOS 上运行');
  // 7z 解压会应用 umask；与 CI 保持一致，避免随包启动器失去其他用户的执行位。
  process.umask(0o022);
  const workflow = parse(readFileSync(join(root, '.github/workflows/build-desktop-release.yml'), 'utf8'));
  const { inputs, arches, explicitEnv, force } = parseLocalOptions(args, workflow.on.workflow_dispatch.inputs);
  if (!explicitEnv && process.stdin.isTTY) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await prompt.question(`打包环境 prod / uat / both（回车 = ${inputs.build_env}）：`)).trim();
      if (answer && !['prod', 'uat', 'both'].includes(answer)) throw new Error('环境只能是 prod、uat 或 both');
      inputs.build_env = answer || inputs.build_env;
    } finally { prompt.close(); }
  }
  if (arches.includes('arm64') && process.arch !== 'arm64') throw new Error('双架构本地构建需要 Apple Silicon Mac');
  if (arches.includes('x64')) run('/usr/bin/arch', ['-x86_64', '/usr/bin/true']);
  const cache = join(root, 'apps/desktop/.mac-build');
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  chmodSync(cache, 0o700);
  mkdirSync(join(cache, 'runs'), { recursive: true });
  const pnpmCli = realpathSync(run('which', ['pnpm'], { capture: true }));
  const downloadStore = run('pnpm', ['store', 'path'], { capture: true }).replace(/[/\\]v\d+$/, '');
  const files = snapshotFiles(root).sort();
  const hash = createHash('sha256');
  for (const file of files) {
    const path = join(root, file); const stat = lstatSync(path);
    hash.update(file).update('\0').update(String(stat.mode & 0o777)).update('\0')
      .update(stat.isSymbolicLink() ? readlinkSync(path) : hashFile(path));
  }
  hash.update(JSON.stringify({ inputs, node: process.versions.node,
    sha: run('git', ['rev-parse', 'HEAD'], { capture: true }),
    clang: run('xcrun', ['clang', '--version'], { capture: true }),
    sdk: run('xcrun', ['--show-sdk-version'], { capture: true }),
    runtimeEnv: [process.env.ENV_PROD_B64, process.env.ENV_UAT_B64, process.env.ENV_DEMO_LOCAL_B64],
    buildOverrides: Object.entries(process.env).filter(([key]) => /^(MOBILEWORK_|OPENWORK_|VITE_|UV_|PIP_|ELECTRON_|RIPGREP_|PYTHON|CC$|CXX$|CFLAGS$|LDFLAGS$|npm_config_|pnpm_config_)/.test(key)).sort(([a], [b]) => a.localeCompare(b)) }));
  const cacheFile = join(cache, 'artifacts', `${hash.digest('hex')}.json`);
  mkdirSync(dirname(cacheFile), { recursive: true });
  const previous = !force && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : { entries: {} };
  const outputRoot = join(root, 'apps/desktop/dist-electron/local-unsigned');
  const buildEnvs = inputs.build_env === 'both' ? ['prod', 'uat'] : [inputs.build_env];
  const pending = [];
  for (const arch of arches) for (const buildEnv of buildEnvs) {
    const entry = previous.entries[`${buildEnv}/${arch}`];
    if (validArtifactCache(entry, outputRoot)) console.log(`[缓存校验通过] ${buildEnv}/${arch}：${entry.directory}`);
    else pending.push({ arch, buildEnv });
  }
  if (!pending.length) { console.log('源码、配置与工具版本未变化，直接复用已校验的未签名产物。'); return; }
  const work = mkdtempSync(join(cache, 'runs/build-'));
  const output = join(outputRoot, work.split('/').pop());
  const snapshot = join(work, 'source');
  copySnapshot(root, snapshot, files);
  // 相同输入下两种架构共用一个身份戳，失败后重跑也不会让两种架构的构建标记分叉。
  if (!previous.stamp) {
    run(process.execPath, ['scripts/release/build-stamp.mjs', '--version-mode=keep', '--no-tag'], { env: { ...process.env, CI: 'true', TZ: 'Asia/Shanghai' } });
    previous.stamp = JSON.parse(readFileSync(join(root, 'apps/desktop/resources/build-info.json'), 'utf8'));
  }
  const stamp = previous.stamp;
  const steps = workflow.jobs.build.steps;
  const bunVersion = workflow.env.MOBILEWORK_BUILD_BUN_VERSION;
  const loadEnv = steps.find(step => step.name?.startsWith('Write runtime env'));
  const applyFeatures = steps.find(step => step.name?.startsWith('Apply build feature switches'));
  const bakeFlags = steps.find(step => step.name === 'Bake per-env DevTools / CDP flags into build-info.json');
  if (!/^\d+\.\d+\.\d+$/.test(bunVersion) || !loadEnv || !applyFeatures || !bakeFlags) throw new Error('无法读取发布工作流配置');
  console.log(`构建目录：${work}\n产物目录：${output}\n顺序：${arches.join(' → ')}；不签名、不公证`);
  for (const arch of arches.filter(arch => pending.some(entry => entry.arch === arch))) {
    const tools = toolchain(arch, join(cache, 'tools'), bunVersion, pnpmCli);
    for (const buildEnv of buildEnvs.filter(buildEnv => pending.some(entry => entry.arch === arch && entry.buildEnv === buildEnv))) {
      const checkout = join(work, `${buildEnv}-${arch}`);
      cpSync(snapshot, checkout, { recursive: true, verbatimSymlinks: true });
      const desktop = join(checkout, 'apps/desktop');
      const env = unsignedBuildEnvironment(tools.env, inputs, buildEnv, workflow);
      mkdirSync(join(checkout, '.build-tmp'), { recursive: true });
      env.TMPDIR = join(checkout, '.build-tmp');
      env.MOBILEWORK_DOWNLOAD_CACHE = join(cache, 'downloads');
      env.TARGET = arch === 'x64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin';
      env.npm_config_arch = arch;
      env.npm_config_target_arch = arch;
      // 下载缓存可共享；依赖使用实体副本，并禁用原生编译结果缓存。
      applyIsolatedDependencyCache(env, downloadStore);
      const pnpm = [pnpmCli];
      const exec = (command, args, extra = {}) => run(command, args, { cwd: checkout, env, ...extra });
      console.log(`\n=== ${buildEnv} / ${arch} ===`);
      exec('bash', ['-c', loadEnv.run], { env: { ...env, BUILD_ENV: buildEnv } });
      exec('bash', ['-c', applyFeatures.run], { env: { ...env, ...workflowEnvironment(applyFeatures.env, { inputs, matrix: { build_env: buildEnv } }) } });
      const prebuiltDir = join(cache, 'prebuilt', arch, `${env.RIPGREP_TAG}-${env.UV_TAG}`);
      const prebuiltManifest = join(prebuiltDir, 'bins.json');
      let bins = existsSync(prebuiltManifest) ? JSON.parse(readFileSync(prebuiltManifest, 'utf8')) : {};
      if (!['RIPGREP_BIN', 'UV_BIN'].every(key => bins[key] && existsSync(bins[key].path) && hashFile(bins[key].path) === bins[key].sha256)) {
        const fetched = exec('bash', ['apps/desktop/scripts/ci-fetch-prebuilt-bins.sh', 'mac', arch], { env: { ...env, OUT: prebuiltDir }, capture: true });
        bins = {};
        for (const line of fetched.split('\n')) {
          const match = /^(RIPGREP_BIN|UV_BIN)=(.+)$/.exec(line);
          if (match) bins[match[1]] = { path: match[2], sha256: hashFile(match[2]) };
        }
        writeFileSync(prebuiltManifest, JSON.stringify(bins));
      }
      for (const key of ['RIPGREP_BIN', 'UV_BIN']) {
        if (!bins[key]) throw new Error(`缺少 ${arch} 的 ${key}`);
        env[key] = bins[key].path;
        const actual = exec('lipo', ['-archs', env[key]], { capture: true });
        if (actual !== (arch === 'x64' ? 'x86_64' : 'arm64')) throw new Error(`${key} 架构不正确`);
      }
      exec(tools.node, [...pnpm, 'install', '--frozen-lockfile']);
      mkdirSync(join(desktop, 'resources'), { recursive: true });
      writeFileSync(join(desktop, 'resources/build-info.json'), JSON.stringify(stamp, null, 2));
      exec('bash', ['-c', bakeFlags.run], { env: { ...env, ...workflowEnvironment(bakeFlags.env, { matrix: {
        build_env: buildEnv, disable_devtools: env.MOBILEWORK_DISABLE_DEVTOOLS, enable_cdp: env.MOBILEWORK_ENABLE_CDP,
      } }) } });
      exec(tools.node, ['apps/desktop/scripts/desktop-release-stage.mjs', 'app']);
      verifyUnsignedApp(desktop, arch, env);
      exec(tools.node, ['apps/desktop/scripts/desktop-release-stage.mjs', 'components'], {
        env: unsignedStepEnvironment(steps.find(step => step.name === 'Build LibreOffice component package'), env, inputs, buildEnv),
      });
      const officeBinary = join(desktop, 'resources/sidecars/libreoffice/LibreOffice.app/Contents/MacOS/soffice');
      const officeArches = exec('lipo', ['-archs', officeBinary], { capture: true }).split(' ');
      if (!officeArches.includes(arch === 'x64' ? 'x86_64' : 'arm64')) throw new Error('LibreOffice 组件架构不正确');
      const destination = join(output, buildEnv, arch);
      mkdirSync(destination, { recursive: true });
      const artifacts = readdirSync(join(desktop, 'dist-electron')).filter(file => /\.(dmg|zip|blockmap|yml|7z|meta)$/.test(file));
      if (!artifacts.some(file => file.endsWith('.dmg')) || !artifacts.some(file => file.endsWith('.zip'))) throw new Error('缺少 DMG 或 ZIP 安装包');
      for (const file of artifacts) cpSync(join(desktop, 'dist-electron', file), join(destination, file));
      writeFileSync(join(destination, 'build-info.json'), readFileSync(join(desktop, 'resources/build-info.json')));
      previous.entries[`${buildEnv}/${arch}`] = { directory: destination,
        files: Object.fromEntries(readdirSync(destination).map(file => [file, hashFile(join(destination, file))])) };
      writeFileSync(`${cacheFile}.${process.pid}.partial`, JSON.stringify(previous, null, 2));
      renameSync(`${cacheFile}.${process.pid}.partial`, cacheFile);
      console.log(`完成：${destination}`);
    }
  }
  console.log(`\n全部完成：${output}\n签名和公证请继续使用独立的本地签名脚本。`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
