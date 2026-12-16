import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, posix, win32 } from 'node:path';
import { resolveWorkflowBash } from '../../../scripts/lib/workflow-bash.mjs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { parseLocalOptions, unsignedBuildEnvironment, unsignedStepEnvironment, applyIsolatedDependencyCache, workflowEnvironment, snapshotFiles, verifyMachOArchitecture, isArtifactCacheDirectory } from './package-mac-oneclick.mjs';
import { applyMacUnsignedEnvironment, macUnsignedOverrides } from './mac-unsigned.mjs';
const root = new URL('../../../', import.meta.url);
const workflow = parse(readFileSync(new URL('.github/workflows/build-desktop-release.yml', root), 'utf8'));
const definitions = workflow.on.workflow_dispatch.inputs;

test('本地默认构建 x64、arm64，功能配置直接沿用工作流默认值', () => {
  const { inputs, arches } = parseLocalOptions([], definitions);
  assert.deepEqual(arches, ['x64', 'arm64']);
  for (const [key, def] of Object.entries(definitions)) assert.equal(inputs[key], def.default);
});
test('支持单架构重跑、两个环境及 CI 功能覆盖，非法输入提前失败', () => {
  const result = parseLocalOptions(['both', '--arch=x64', '--cdp', '--keep-devtools', '--input=mw_context_skill_anchor=true', '--input=obfuscate=off'], definitions);
  assert.deepEqual(result.arches, ['x64']);
  assert.equal(result.inputs.build_env, 'both');
  assert.equal(result.inputs.mw_context_skill_anchor, true);
  assert.equal(result.inputs.obfuscate, 'off');
  for (const arg of ['--arch=ia32', '--input=ref=evil', '--input=mw_context_skill_anchor=1', '--input=obfuscate=bad']) assert.throws(() => parseLocalOptions([arg], definitions));
});
test('未签名构建清除继承凭据、旧架构、功能开关及发布 token', () => {
  const { inputs } = parseLocalOptions(['uat'], definitions);
  const base = { PATH: '/bin', CSC_LINK: 'certificate', CSC_NAME: 'identity', APPLE_ID: 'account', MACOS_NOTARIZE: 'true', TARGET: 'old-target', GITHUB_TOKEN: 'token', MOBILEWORK_DISABLE_DEVTOOLS: '1', MOBILEWORK_ENABLE_CDP: '0', RIPGREP_BIN: '/old/rg' };
  const env = unsignedBuildEnvironment(base, inputs, 'uat', workflow);
  assert.equal(env.CSC_LINK, undefined);
  assert.equal(env.CSC_NAME, undefined);
  assert.equal(env.APPLE_ID, undefined);
  assert.equal(env.TARGET, undefined);
  assert.equal(env.RIPGREP_BIN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.CSC_IDENTITY_AUTO_DISCOVERY, 'false');
  assert.equal(env.MACOS_NOTARIZE, 'false');
  assert.equal(env.MOBILEWORK_DISABLE_DEVTOOLS, '0');
  assert.equal(env.MOBILEWORK_ENABLE_CDP, '1');
  assert.equal(env.MW_PROMPT_POLICY, definitions.mw_prompt_policy.default);
  assert.equal(base.CSC_LINK, 'certificate');
});
test('正式包默认关闭诊断，显式输入可覆盖环境默认值', () => {
  for (const [args, expected] of [[['prod'], ['1', '0']], [['prod', '--cdp', '--keep-devtools'], ['0', '1']]]) {
    const { inputs } = parseLocalOptions(args, definitions);
    const env = unsignedBuildEnvironment({}, inputs, 'prod', workflow);
    assert.deepEqual([env.MOBILEWORK_DISABLE_DEVTOOLS, env.MOBILEWORK_ENABLE_CDP], expected);
  }
});
test('未签名配置明确关闭应用、DMG 签名和公证，已签名构建不变', () => {
  const base = { CSC_LINK: 'certificate', MACOS_NOTARIZE: 'true' };
  applyMacUnsignedEnvironment(base);
  assert.equal(base.MACOS_NOTARIZE, 'true');
  assert.deepEqual(macUnsignedOverrides(base), {});
  assert.deepEqual(macUnsignedOverrides({ MOBILEWORK_MAC_UNSIGNED: '1' }), {
    forceCodeSigning: false, mac: { identity: null, notarize: false }, dmg: { sign: false },
  });
});
test('工作流新增不支持的表达式时明确失败，不静默丢失配置', () => {
  assert.throws(() => workflowEnvironment({ VALUE: '${{ inputs.unknown }}' }, { inputs: {} }), /缺少/);
  assert.throws(() => workflowEnvironment({ VALUE: '${{ format("x", inputs.a) }}' }, { inputs: {} }), /尚不支持/);
});
test('源码快照排除构建目录和本地输出，不带入现有架构依赖', t => {
  const base = fileURLToPath(new URL('apps/desktop/.mac-build/tests/', root));
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(join(base, 'snapshot-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', directory]).status, 0);
  writeFileSync(join(directory, '.gitignore'), 'node_modules/\napps/desktop/.mac-build/\n');
  for (const name of ['source.mjs', 'outputs/log', 'node_modules/dependency', 'apps/desktop/.mac-build/old']) {
    const target = join(directory, name);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, 'fixture');
  }
  assert.deepEqual(snapshotFiles(directory).sort(), ['.gitignore', 'source.mjs']);
});


test('真实 Mach-O 校验能拒绝混入的另一架构', { skip: process.platform !== 'darwin' }, t => {
  const base = fileURLToPath(new URL('apps/desktop/.mac-build/tests/', root));
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(join(base, 'arch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [arch, clangArch] of [['x64', 'x86_64'], ['arm64', 'arm64']]) {
    const target = join(directory, arch); mkdirSync(target);
    const source = join(target, 'tiny.c'); writeFileSync(source, 'int main(void) { return 0; }');
    const result = spawnSync('xcrun', ['clang', '-arch', clangArch, '-c', source, '-o', join(target, 'tiny.o')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(verifyMachOArchitecture(target, arch), 1);
    assert.throws(() => verifyMachOArchitecture(target, arch === 'x64' ? 'arm64' : 'x64'), /混入其他架构/);
  }
});

test('CI 和本地共用发布命令入口，已签名、未签名组件行为明确分开', async () => {
  const { releaseStageArguments } = await import('./desktop-release-stage.mjs');
  const steps = workflow.jobs.build.steps;
  const app = steps.find(step => step.name === 'Package Electron desktop');
  const components = steps.find(step => step.name === 'Build LibreOffice component package');
  assert.match(app.run, /node apps\/desktop\/scripts\/desktop-release-stage.mjs app\s*$/);
  assert.match(components.run, /node apps\/desktop\/scripts\/desktop-release-stage.mjs components\s*$/);
  assert.deepEqual(releaseStageArguments('app', 'darwin', true).slice(-2), ['--publish', 'never']);
  assert.deepEqual(releaseStageArguments('app', 'linux', false).slice(-3), ['--linux', 'deb', '--layout=archives']);
  assert.deepEqual(releaseStageArguments('components', 'darwin', true).slice(-2), ['--no-sign', '--no-notarize']);
  assert.equal(releaseStageArguments('components', 'darwin', false).at(-1), 'package:libreoffice');
  assert.throws(() => releaseStageArguments('unknown', 'darwin', true));
  assert.equal(steps.find(step => step.uses?.startsWith('oven-sh/setup-bun')).with['bun-version'], '${{ env.MOBILEWORK_BUILD_BUN_VERSION }}');
  assert.match(steps.find(step => step.uses?.startsWith('oven-sh/setup-bun')).with['bun-download-url'], /bun-darwin-x64-baseline\.zip/);
  assert.ok(workflow.env.RIPGREP_TAG && workflow.env.UV_TAG);
});

test('缓存校验检测文件修改、缺失和越界，强制重建不使用旧产物', async t => {
  const { hashFile, validArtifactCache } = await import('./package-mac-oneclick.mjs');
  const base = fileURLToPath(new URL('apps/desktop/.mac-build/tests/', root));
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(join(base, 'cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of ['app.dmg', 'app.zip']) writeFileSync(join(folder, name), 'unsigned-original');
  const entry = { directory: folder, files: Object.fromEntries(['app.dmg', 'app.zip'].map(name => [name, hashFile(join(folder, name))])) };
  assert.equal(validArtifactCache(entry, base), true);
  writeFileSync(join(folder, 'app.dmg'), 'signed-after-build');
  assert.equal(validArtifactCache(entry, base), false);
  assert.equal(validArtifactCache(entry, join(base, 'another-root')), false);
  rmSync(join(folder, 'app.zip'));
  assert.equal(validArtifactCache(entry, base), false);
  assert.equal(parseLocalOptions(['prod', '--force'], definitions).force, true);
});

test('工作流新增准备步骤时必须审查本地同步，禁止静默遗漏', () => {
  assert.deepEqual(workflow.jobs.build.steps.map(step => step.name ?? step.uses), [
    'Free up disk space (Linux)',
    'Checkout (stamped ref)',
    'Download release build-info',
    'Bake per-env DevTools / CDP flags into build-info.json',
    'pnpm/action-setup@v4',
    'actions/setup-node@v6',
    'oven-sh/setup-bun@v2',
    'Linux build deps (WebKitGTK + deb packaging)',
    'Download prebuilt ripgrep / uv',
    'Write runtime env (.env.${{ matrix.build_env }})',
    'Apply build feature switches (.env.${{ matrix.build_env }})',
    'Install dependencies',
    'Test Linux Coder sandbox packaging',
    'Write macOS notary key',
    'Install system fpm for arm64 deb packaging',
    'Package Electron desktop',
    'Build LibreOffice component package',
    'Upload LibreOffice component package',
    'actions/upload-artifact@v4',
  ], '新增或重排构建步骤后，须同步本地入口或明确标记为 CI 专属步骤');
  const setupNode = workflow.jobs.build.steps.find(step => step.uses?.startsWith('actions/setup-node'));
  assert.equal(String(setupNode.with['node-version']), readFileSync(new URL('.nvmrc', root), 'utf8').trim());
  const packageManager = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).packageManager;
  assert.equal(workflow.jobs.build.steps.find(step => step.uses?.startsWith('pnpm/action-setup')).with.version, packageManager.split('@')[1]);
});

test('组件下载缓存复用完整内容，损坏缓存重下，失败下载不写成功记录', async t => {
  const { curlDownloadToFile, fileSha256 } = await import('./ripgrep-sidecar.mjs');
  const base = fileURLToPath(new URL('apps/desktop/.mac-build/tests/', root));
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(join(base, 'download-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cacheDir = join(folder, 'cache'); const target = join(folder, 'archive');
  let calls = 0;
  const spawn = (_command, args) => { calls++; writeFileSync(args[args.indexOf('-o') + 1], 'complete archive'); return { status: 0 }; };
  const opts = { spawn, cacheDir };
  assert.equal(curlDownloadToFile('https://fixture.test/x64-v1.tar.gz', target, opts).status, 0);
  rmSync(target);
  assert.equal(curlDownloadToFile('https://fixture.test/x64-v1.tar.gz', target, opts).status, 0);
  assert.equal(calls, 1);
  assert.equal(readFileSync(target, 'utf8'), 'complete archive');
  const { readdirSync } = await import('node:fs');
  const cached = readdirSync(cacheDir).find(file => !file.endsWith('.sha256'));
  writeFileSync(join(cacheDir, cached), 'corrupted');
  curlDownloadToFile('https://fixture.test/x64-v1.tar.gz', target, opts);
  assert.equal(calls, 2);
  assert.equal(fileSha256(join(cacheDir, cached)), fileSha256(target));
  curlDownloadToFile('https://fixture.test/arm64-v1.tar.gz', target, opts);
  assert.equal(calls, 3);
  const count = readdirSync(cacheDir).length;
  assert.equal(curlDownloadToFile('https://fixture.test/failed', target, { cacheDir, spawn: () => ({ status: 22 }) }).status, 22);
  assert.equal(readdirSync(cacheDir).length, count);
});


test('组件阶段跟随工作流环境，依赖安装命令变更须同步本地入口', () => {
  const { inputs } = parseLocalOptions([], definitions);
  const step = structuredClone(workflow.jobs.build.steps.find(step => step.name === 'Build LibreOffice component package'));
  step.env.COMPONENT_OPTION = 'new-option';
  const env = unsignedStepEnvironment(step, { CSC_LINK: 'do-not-use' }, inputs, 'prod');
  assert.equal(env.COMPONENT_OPTION, 'new-option');
  assert.equal(env.MOBILEWORK_LIBREOFFICE_MIRROR, step.env.MOBILEWORK_LIBREOFFICE_MIRROR);
  assert.equal(env.CSC_LINK, undefined);
  assert.equal(workflow.jobs.build.steps.find(step => step.name === 'Install dependencies').run.trim(), 'pnpm install --frozen-lockfile');
});


test('实际 pnpm 配置关闭原生编译缓存并使用实体副本', () => {
  const env = { ...process.env, COREPACK_ENABLE_PROJECT_SPEC: '0' };
  const store = fileURLToPath(new URL('apps/desktop/.mac-build/tests/store', root));
  applyIsolatedDependencyCache(env, store);
  for (const [key, value] of [['side-effects-cache', 'false'], ['package-import-method', 'copy'], ['store-dir', store]]) {
    const result = spawnSync('pnpm', ['config', 'get', key], { cwd: fileURLToPath(root), env, encoding: 'utf8', shell: process.platform === 'win32' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), value);
  }
});


test('bun-pty 多架构备选库仅在当前架构的目标库正确时允许保留', { skip: process.platform !== 'darwin' }, t => {
  const base = fileURLToPath(new URL('apps/desktop/.mac-build/tests/', root));
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(join(base, 'pty-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const libs = join(directory, 'node_modules/bun-pty/rust-pty/target/release');
  mkdirSync(libs, { recursive: true });
  const source = join(directory, 'tiny.c'); writeFileSync(source, 'int main(void) { return 0; }');
  for (const [arch, name] of [['x86_64', 'librust_pty.dylib'], ['arm64', 'librust_pty_arm64.dylib']]) {
    const result = spawnSync('xcrun', ['clang', '-arch', arch, '-c', source, '-o', join(libs, name)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(verifyMachOArchitecture(directory, 'x64'), 2);
  assert.equal(verifyMachOArchitecture(directory, 'arm64'), 2);
  rmSync(join(libs, 'librust_pty.dylib'));
  assert.throws(() => verifyMachOArchitecture(directory, 'x64'), /混入其他架构/);
});


test('缓存目录边界兼容 POSIX、Windows 盘符、反斜线和 UNC 路径', () => {
  for (const [paths, root] of [[posix, '/build/output'], [win32, 'C:\\build\\output'], [win32, '\\\\server\\share\\output']]) {
    assert.equal(isArtifactCacheDirectory(paths.join(root, 'run', 'arm64'), root, paths), true);
    assert.equal(isArtifactCacheDirectory(root, root, paths), false);
    assert.equal(isArtifactCacheDirectory(paths.join(root, '..'), root, paths), false);
    assert.equal(isArtifactCacheDirectory(`${root}-outside`, root, paths), false);
    assert.equal(isArtifactCacheDirectory(paths.join(root, 'run', '..', '..', 'outside'), root, paths), false);
  }
  assert.equal(isArtifactCacheDirectory('D:\\output\\run', 'C:\\output', win32), false);
  assert.equal(isArtifactCacheDirectory('c:/OUTPUT/run', 'C:\\output', win32), true);
});

test('Windows 优先 Git Bash，拒绝 WSL，保留显式覆盖与非标准 Git 安装路径', () => {
  const gitBash = 'D:\\开发工具\\Git\\bin\\bash.exe';
  const wsl = 'C:\\Windows\\System32\\bash.exe';
  const calls = [];
  const spawn = (command, args) => {
    calls.push(command);
    if (command === 'where.exe') return { status: 0, stdout: args[0] === 'git.exe' ? 'D:\\开发工具\\Git\\cmd\\git.exe\r\n' : `${wsl}\r\n${gitBash}\r\n` };
    if (command === gitBash) return { status: 0, stdout: 'MINGW64_NT-10.0\n' };
    if (command === wsl) return { status: 0, stdout: 'Linux\n' };
    return { status: 1, stdout: '' };
  };
  assert.equal(resolveWorkflowBash({ platform: 'win32', env: {}, spawn }), gitBash);
  assert.equal(calls.includes(wsl), false, 'Git 安装路径优先于 PATH 中的 WSL');
  assert.equal(resolveWorkflowBash({ platform: 'win32', env: { MOBILEWORK_TEST_BASH: gitBash }, spawn }), gitBash);
  assert.throws(() => resolveWorkflowBash({ platform: 'win32', env: { MOBILEWORK_TEST_BASH: wsl }, spawn }), /不能使用 WSL/);
  assert.throws(() => resolveWorkflowBash({ platform: 'win32', env: {}, spawn: () => ({ status: 1, stdout: '' }) }), /Git for Windows/);
  for (const platform of ['linux', 'darwin']) {
    const unexpected = () => { throw new Error('非 Windows 不应查找 Git Bash'); };
    assert.equal(resolveWorkflowBash({ platform, env: {}, spawn: unexpected }), 'bash');
    assert.equal(resolveWorkflowBash({ platform, env: { MOBILEWORK_TEST_BASH: '/custom/bash' }, spawn: unexpected }), '/custom/bash');
  }
});
