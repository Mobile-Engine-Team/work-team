import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { MOBILE_CODER_HOST_BINARY } from '../electron/engine-runtime.mjs';
import { assertCompileHostMatchesTarget, assertMobileCoderBundle, assertPortableTree, compiledHostDigest, copyRuntimeLocalDependencies, discardStagedFileArchives, findPdfjsCmapDir, hostLibc, isForeignPlatformSegment, listNativeRuntimeFiles, MOBILE_CODER_HOST_COMPILE_ARGS, MOBILE_CODER_RUNTIME_FILES, parkNodeModules, patchCanvasLookup, patchPdfjsCmapLookup, patchPdfRenderSkill, readCanvasVersion, restoreParkedNodeModules, shouldReuseCompiledHost, stageCanvasRuntime, stagePdfjsCmaps } from './prepare-mobile-coder.mjs';
const parent = resolve(import.meta.dirname, '../../../outputs/mc-sdk-package-tests');
mkdirSync(parent, { recursive: true });
test('发布只复制本地SDK归档，普通解析依赖交给冻结锁文件安装', t => {
  const root = mkdtempSync(join(parent, 'archives-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source/runtime'), destination = join(root, 'destination/runtime');
  mkdirSync(source, { recursive: true }); mkdirSync(destination, { recursive: true });
  writeFileSync(join(root, 'source/sdk.tgz'), 'archive');
  copyRuntimeLocalDependencies(source, destination, { engine: 'file:../sdk.tgz', 'jsonc-parser': '3.3.1' });
  assert.equal(readFileSync(join(root, 'destination/sdk.tgz'), 'utf8'), 'archive');
  discardStagedFileArchives(destination, { engine: 'file:../sdk.tgz', 'jsonc-parser': '3.3.1' });
  assert.equal(existsSync(join(root, 'destination/sdk.tgz')), false);
  assert.equal(existsSync(join(root, 'destination')), true);
});
test('安装包启动不再读取引擎原包', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../../../vendor/mobile-coder-runtime/serve.ts'), 'utf8');
  assert.equal(source.includes('archiveHash'), false);
  assert.equal(source.includes('Bun.file(archive)'), false);
});
test('目录依赖只发布清单文件，下一次发布删除已移除的文件', t => {
  const root = mkdtempSync(join(parent, 'local-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source/runtime'), destination = join(root, 'destination/runtime');
  const pkg = join(root, 'source/packages/paths');
  mkdirSync(source, { recursive: true }); mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ files: ['policy.mjs', 'entry.mjs'] }));
  writeFileSync(join(pkg, 'policy.mjs'), 'export const revision = 1');
  writeFileSync(join(pkg, 'entry.mjs'), 'entry');
  writeFileSync(join(pkg, 'private.test.mjs'), 'test only');
  const dependencies = { paths: 'file:../packages/paths' };
  copyRuntimeLocalDependencies(source, destination, dependencies);
  const staged = join(root, 'destination/packages/paths');
  assert.equal(readFileSync(join(staged, 'policy.mjs'), 'utf8'), 'export const revision = 1');
  assert.equal(existsSync(join(staged, 'private.test.mjs')), false);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ files: ['policy.mjs'] }));
  writeFileSync(join(pkg, 'policy.mjs'), 'export const revision = 2');
  copyRuntimeLocalDependencies(source, destination, dependencies);
  assert.equal(readFileSync(join(staged, 'policy.mjs'), 'utf8'), 'export const revision = 2');
  assert.equal(existsSync(join(staged, 'entry.mjs')), false);
});
test('本地目录依赖变化同时使安装摘要和宿主编译摘要失效', async t => {
  const { installInputsDigest } = await import('../../../vendor/mobile-coder-runtime/install-dependencies.mjs');
  const root = mkdtempSync(join(parent, 'directory-digest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, 'paths'); mkdirSync(pkg);
  for (const file of MOBILE_CODER_RUNTIME_FILES) writeFileSync(join(root, file), file === 'package.json' ? JSON.stringify({ dependencies: { paths: 'file:./paths' } }) : file);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ files: ['policy.mjs'] }));
  writeFileSync(join(pkg, 'policy.mjs'), 'one');
  const compiled = compiledHostDigest(root, '1.3.14'), installed = installInputsDigest({ cwd: root });
  writeFileSync(join(pkg, 'private.test.mjs'), 'not shipped');
  assert.equal(compiledHostDigest(root, '1.3.14'), compiled);
  assert.equal(installInputsDigest({ cwd: root }), installed);
  writeFileSync(join(pkg, 'policy.mjs'), 'two');
  assert.notEqual(compiledHostDigest(root, '1.3.14'), compiled);
  assert.notEqual(installInputsDigest({ cwd: root }), installed);
});
test('发布依赖拒绝指向工作树的目录链接', () => {
  const root = mkdtempSync(join(parent, 'links-'));
  mkdirSync(join(root, 'source'));
  mkdirSync(join(root, 'deps'));
  symlinkSync(join(root, 'source'), join(root, 'deps', 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertPortableTree(join(root, 'deps')), /符号链接/);
});
test('发布依赖允许 node_modules 内部链接，并拒绝链接逃出发布目录', t => {
  const root = mkdtempSync(join(parent, 'portable-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nodeModules = join(root, 'node_modules');
  const packageDir = join(nodeModules, '@mobile-coder', 'engine');
  const binDir = join(nodeModules, '.bin');
  mkdirSync(packageDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(packageDir, 'cli.js'), 'cli');
  symlinkSync(packageDir, join(binDir, 'engine'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.doesNotThrow(() => assertPortableTree(nodeModules));
  const outside = mkdtempSync(join(parent, 'outside-dependency-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, join(nodeModules, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertPortableTree(nodeModules), /符号链接/);
});
test('发布校验拒绝错平台、篡改入口和错误版本', () => {
  const root = mkdtempSync(join(parent, 'manifest-'));
  const runtime = join(root, 'mobile-coder-runtime');
  const pkg = join(runtime, 'node_modules/@mobile-coder/engine');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '0.1.1' }));
  const entry = 'mobile-coder-runtime/serve.ts';
  writeFileSync(join(root, entry), 'original');
  const manifest = { engineProvider: 'mobile-coder', platform: process.platform, arch: process.arch, packages: { '@mobile-coder/engine': '0.1.1' }, hashes: { [entry]: createHash('sha256').update('original').digest('hex') } };
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  if (process.platform === 'win32') assert.throws(() => assertMobileCoderBundle(root), /必须包含沙箱/);
  manifest.platform = 'darwin';
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(assertMobileCoderBundle(root, 'darwin').engineProvider, 'mobile-coder');
  assert.throws(() => assertMobileCoderBundle(root, 'wrong'), /平台/);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  assert.throws(() => assertMobileCoderBundle(root, 'darwin'), /版本/);
  writeFileSync(join(root, entry), 'changed');
  assert.throws(() => assertMobileCoderBundle(root, 'darwin'), /哈希/);
});

test('编译后的发布目录不要求已裁掉的纯脚本包', t => {
  const root = mkdtempSync(join(parent, 'compiled-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runtime = join(root, 'mobile-coder-runtime');
  mkdirSync(join(runtime, 'node_modules'), { recursive: true });
  const entry = `mobile-coder-runtime/${MOBILE_CODER_HOST_BINARY}`;
  writeFileSync(join(root, entry), 'host');
  const manifest = {
    engineProvider: 'mobile-coder', platform: 'darwin', arch: process.arch, entry: MOBILE_CODER_HOST_BINARY,
    packages: { '@mobile-coder/engine': '0.1.2' },
    hashes: { [entry]: createHash('sha256').update('host').digest('hex') },
  };
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(assertMobileCoderBundle(root, 'darwin').entry, MOBILE_CODER_HOST_BINARY);
  manifest.entry = 'serve.ts';
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => assertMobileCoderBundle(root, 'darwin'), /版本/);
});

test('运行时发布清单同时覆盖工作区配置和兼容预加载文件', () => {
  for (const file of ['pnpm-workspace.yaml', 'engine-config-compat.mjs', 'engine-config-preload.mjs', 'skill-policy-runtime.mjs', 'model-config-runtime.mjs', 'patch-plan-exit-confirmation.mjs', 'mobile-coder-engine-request-context.patch', 'mobile-coder-plugin-request-context.patch']) assert(MOBILE_CODER_RUNTIME_FILES.includes(file));
  assert.equal(new Set(MOBILE_CODER_RUNTIME_FILES).size, MOBILE_CODER_RUNTIME_FILES.length);
});

// 交互式工具（question、plan_enter/plan_exit）的开关只在引擎进程启动时读一次；赋值必须排在加载引擎之前，
// 否则工具注册机会回到「按 CLIENT 白名单」的旧行为，提问面板再次消失。
test('运行时入口在加载引擎前声明交互式工具开关', () => {
  const entry = resolve(import.meta.dirname, '../../../vendor/mobile-coder-runtime/serve.ts');
  const source = readFileSync(entry, 'utf8');
  const flag = 'process.env.MOBILE_CODER_ENABLE_INTERACTIVE_TOOLS = "1";';
  const cmaps = 'process.env.MOBILE_CODER_PDFJS_CMAP_DIR = pdfjsCmaps;';
  const engineImport = 'await import("@mobile-coder/engine/server/server")';
  const workerImport = 'await import("@mobile-coder/engine/session/worker-entry-ndjson")';
  assert(source.includes(flag), `运行时入口缺少交互式工具开关：${entry}`);
  assert(source.includes(cmaps), `运行时入口缺少 PDF 字符映射目录：${entry}`);
  assert(source.includes('process.env.MOBILE_CODER_CANVAS_DIR = canvasDir;'), `运行时入口缺少 PDF 画布目录：${entry}`);
  assert(source.indexOf(workerImport) > source.indexOf(cmaps), 'worker 必须在字符映射目录声明之后加载');
  assert(source.indexOf(workerImport) > source.indexOf('MOBILE_CODER_CANVAS_DIR'), 'worker 必须在画布目录声明之后加载');
  assert(source.includes('if (!compiled) process.execArgv.push("--preload", configPreload);'));
  const flagAt = source.indexOf(flag);
  const workerAt = source.indexOf(workerImport);
  const importAt = source.indexOf(engineImport);
  assert(workerAt > flagAt, 'worker 入口必须在交互式工具开关之后加载');
  assert(importAt > workerAt, '主服务入口必须在 worker 分支之后加载');
});

test('只保留当前平台的本机扩展，并把完整依赖与精简目录对调', t => {
  const root = mkdtempSync(join(parent, 'native-stage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'node_modules');
  const cache = join(root, '.mobile-coder-node-modules');
  const keptName = `pkg-${process.platform}-${process.arch}`;
  const other = process.platform === 'darwin' ? 'pkg-win32-x64' : 'pkg-darwin-arm64';
  const kept = join(live, keptName);
  mkdirSync(kept, { recursive: true });
  mkdirSync(join(live, other), { recursive: true });
  mkdirSync(join(live, 'effect'), { recursive: true });
  writeFileSync(join(kept, 'binding.node'), 'native');
  writeFileSync(join(kept, 'icudtl.dat'), 'data');
  writeFileSync(join(kept, 'notes.md'), 'skip');
  writeFileSync(join(kept, 'package.json'), '{"name":"kept"}');
  writeFileSync(join(live, other, 'binding.node'), 'other');
  writeFileSync(join(live, 'effect', 'index.ts'), 'source');
  writeFileSync(join(live, '.mobilework-install-inputs.json'), '{"digest":"full"}');
  assert.equal(isForeignPlatformSegment(`pkg-${process.platform}-${process.arch}`), false);
  assert.equal(isForeignPlatformSegment(other), true);
  const relativeKept = listNativeRuntimeFiles(live).map(file => file.slice(live.length + 1).replaceAll('\\', '/')).sort();
  assert.deepEqual(relativeKept, [`${keptName}/binding.node`, `${keptName}/icudtl.dat`, `${keptName}/package.json`]);
  parkNodeModules(live, cache);
  assert.equal(readFileSync(join(live, keptName, 'binding.node'), 'utf8'), 'native');
  assert.equal(existsSync(join(live, keptName, 'notes.md')), false);
  assert.equal(existsSync(join(live, 'effect', 'index.ts')), false);
  assert.equal(readFileSync(join(cache, '.mobilework-install-inputs.json'), 'utf8'), '{"digest":"full"}');
  assert.equal(restoreParkedNodeModules(live, cache), true);
  assert.equal(readFileSync(join(live, 'effect', 'index.ts'), 'utf8'), 'source');
  assert.equal(existsSync(cache), false);
});

test('交叉编译请求不能在另一架构的机器上生成宿主', () => {
  assert.doesNotThrow(() => assertCompileHostMatchesTarget({}, 'win32', 'x64'));
  assert.doesNotThrow(() => assertCompileHostMatchesTarget({ TARGET: 'x86_64-pc-windows-msvc' }, 'win32', 'x64'));
  assert.doesNotThrow(() => assertCompileHostMatchesTarget({ TARGET: 'aarch64-apple-darwin' }, 'darwin', 'arm64'));
  assert.doesNotThrow(() => assertCompileHostMatchesTarget({ TARGET: 'aarch64-unknown-linux-gnu' }, 'linux', 'arm64'));
  assert.throws(() => assertCompileHostMatchesTarget({ TARGET: 'x86_64-apple-darwin' }, 'darwin', 'arm64'), /只能在目标架构/);
});

test('宿主编译会读取外部插件的 package.json', () => {
  assert.ok(MOBILE_CODER_HOST_COMPILE_ARGS.includes('--compile-autoload-package-json'));
});

test('pdfjs 字符映射随宿主发布，并优先读宿主声明的目录', t => {
  const root = mkdtempSync(join(parent, 'pdfjs-cmaps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cmaps = join(root, 'node_modules/.pnpm/pdfjs-dist@4/node_modules/pdfjs-dist/cmaps');
  mkdirSync(cmaps, { recursive: true });
  writeFileSync(join(cmaps, 'Adobe-GB1-UCS2.bcmap'), 'cmap');
  writeFileSync(join(cmaps, 'notes.txt'), 'ignore');
  assert.equal(findPdfjsCmapDir(join(root, 'node_modules')), cmaps);
  const stamp = stagePdfjsCmaps(root);
  assert.equal(readFileSync(join(root, 'pdfjs-cmaps/Adobe-GB1-UCS2.bcmap'), 'utf8'), 'cmap');
  assert.equal(existsSync(join(root, 'pdfjs-cmaps/notes.txt')), false);
  assert.match(readFileSync(stamp, 'utf8'), /^[a-f0-9]{64}\n$/);
  const engine = join(root, 'engine');
  mkdirSync(join(engine, 'src/util'), { recursive: true });
  const runtime = join(engine, 'src/util/pdfjs-runtime.ts');
  writeFileSync(runtime, 'function getPdfjsCMapDir() {\n  const entry = resolvePdfjsEntry()\n}\n');
  assert.equal(patchPdfjsCmapLookup(engine), true);
  assert.equal(patchPdfjsCmapLookup(engine), false);
  const patched = readFileSync(runtime, 'utf8');
  assert(patched.indexOf('MOBILE_CODER_PDFJS_CMAP_DIR') < patched.indexOf('resolvePdfjsEntry()'));
  assert.match(patched, /replace\(\/\\\\\/g, "\/"\)/);
});

test('PDF 画布运行时随宿主发布，并优先加载这份目录', t => {
  const root = mkdtempSync(join(parent, 'canvas-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = join(root, 'cache');
  const live = join(root, 'node_modules');
  const source = join(cache, '.pnpm/@napi-rs+canvas@0.1.100/node_modules/@napi-rs/canvas');
  mkdirSync(source, { recursive: true });
  for (const name of ['package.json', 'index.js', 'js-binding.js', 'geometry.js', 'load-image.js', 'node-canvas.js']) {
    writeFileSync(join(source, name), name === 'package.json' ? '{"name":"@napi-rs/canvas","version":"0.1.100"}' : name);
  }
  assert.equal(readCanvasVersion(cache), '0.1.100');
  const dest = stageCanvasRuntime(live, cache);
  assert.equal(readFileSync(join(dest, 'index.js'), 'utf8'), 'index.js');
  const engine = join(root, 'engine');
  mkdirSync(join(engine, 'src/util'), { recursive: true });
  const runtime = join(engine, 'src/util/canvas-native.ts');
  writeFileSync(runtime, 'export async function ensureCanvas(onProgress?: (msg: string) => void): Promise<CanvasReady> {\n  const version = 1\n}\n');
  assert.equal(patchCanvasLookup(engine), true);
  assert.equal(patchCanvasLookup(engine), false);
  const patched = readFileSync(runtime, 'utf8');
  assert(patched.indexOf('MOBILE_CODER_CANVAS_DIR') < patched.indexOf('const version = 1'));
  const skillDir = join(engine, 'src/skill/builtin');
  mkdirSync(skillDir, { recursive: true });
  const skill = join(skillDir, 'pdf.ts');
  writeFileSync(skill, [
    '- 首次使用 vision/auto 视觉渲染时，工具会自动按需下载 PDF 视觉渲染组件',
    '  （@napi-rs/canvas，约 37MB，缓存于用户目录，后续复用）。下载需要联网。',
    '  若下载失败，工具会自动降级为拆页 PDF 供多模态模型阅读，不影响文本提取。',
    '- Rendering requires @napi-rs/canvas: in dev it ships via node_modules; in the packaged build it is downloaded on first use (~37MB, cached for reuse) and requires network.',
    '',
  ].join('\n'));
  assert.equal(patchPdfRenderSkill(engine), true);
  assert.equal(patchPdfRenderSkill(engine), false);
  const skillText = readFileSync(skill, 'utf8');
  assert.match(skillText, /视觉渲染组件已随应用安装/);
  assert.equal(skillText.includes('37MB'), false);
  assert.equal(hostLibc('win32'), undefined);
  assert.equal(hostLibc('darwin'), undefined);
  assert.ok(['glibc', 'musl'].includes(hostLibc('linux')));
});

test('宿主编译摘要未变时复用已有可执行文件', t => {
  const root = mkdtempSync(join(parent, 'compile-digest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of MOBILE_CODER_RUNTIME_FILES) writeFileSync(join(root, file), file === 'package.json' ? '{"dependencies":{}}' : file);
  const digest = compiledHostDigest(root, '1.3.14');
  const outfile = join(root, 'mobile-coder-host.exe');
  const digestFile = `${outfile}.digest`;
  assert.equal(shouldReuseCompiledHost(outfile, digestFile, digest), false);
  writeFileSync(outfile, 'binary');
  writeFileSync(digestFile, `${digest}\n`);
  assert.equal(shouldReuseCompiledHost(outfile, digestFile, digest), true);
  writeFileSync(join(root, 'serve.ts'), 'changed');
  assert.equal(shouldReuseCompiledHost(outfile, digestFile, compiledHostDigest(root, '1.3.14')), false);
  assert.notEqual(digest, compiledHostDigest(root, '1.3.14', { canvasVersion: '0.1.100' }));
});
