import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, realpathSync, statfsSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertMobileCoderSandboxBundle, mobileCoderSandboxBundlePath, prepareMobileCoderSandboxBundle } from './prepare-mobile-coder-sandbox.mjs';
import { installMobileCoderDependencies, localDependencyFiles } from '../../../vendor/mobile-coder-runtime/install-dependencies.mjs';
import { MOBILE_CODER_HOST_BINARY } from '../electron/engine-runtime.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
export function copyRuntimeLocalDependencies(source, root, dependencies) {
  const directories = [];
  for (const spec of Object.values(dependencies)) {
    if (!spec.startsWith('file:')) continue;
    const dependency = resolve(source, spec.slice('file:'.length));
    const dest = resolve(root, spec.slice('file:'.length));
    mkdirSync(dirname(dest), { recursive: true });
    if (lstatSync(dependency).isDirectory()) {
      directories.push(dest);
      // 目录依赖按包发布清单复制；不带入开发依赖或工作树链接。
      rmSync(dest, { recursive: true, force: true });
      mkdirSync(dest, { recursive: true });
      for (const file of localDependencyFiles(dependency)) {
        const target = join(dest, relative(dependency, file));
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(file, target);
      }
    } else if (!existsSync(dest) || hash(dest) !== hash(dependency)) {
      copyFileSync(dependency, dest);
    }
  }
  return directories;
}

/** 编译已经把归档内容打进宿主。安装包不保留这些 tgz，空目录一并去掉。 */
export function discardStagedFileArchives(root, dependencies) {
  const removed = [];
  for (const spec of Object.values(dependencies ?? {})) {
    if (typeof spec !== 'string' || !spec.startsWith('file:')) continue;
    const dependency = resolve(root, spec.slice('file:'.length));
    if (!existsSync(dependency) || !lstatSync(dependency).isFile()) continue;
    rmSync(dependency);
    removed.push(dependency);
    const parent = dirname(dependency);
    if (parent !== resolve(root) && existsSync(parent) && readdirSync(parent).length === 0) rmSync(parent, { recursive: true });
  }
  return removed;
}

export function assertPortableTree(directory) {
  const root = realpathSync(directory);
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const file = join(current, entry.name);
      if (lstatSync(file).isSymbolicLink()) {
        let target;
        try { target = realpathSync(file); } catch {
          throw new Error(`发布资源包含无法解析的符号链接: ${file}`);
        }
        const targetRelative = relative(root, target);
        if (targetRelative === '..' || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) {
          throw new Error(`发布资源不允许符号链接指向目录外: ${file}`);
        }
      } else if (entry.isDirectory()) {
        visit(file);
      }
    }
  };
  visit(root);
}
const PLATFORM_NAMES = ['win32', 'darwin', 'linux', 'android', 'freebsd', 'openbsd', 'sunos', 'aix'];
const ARCH_TOKENS = ['x86_64', 'aarch64', 'amd64', 'arm64', 'armv7', 'ia32', 'i386', 'x64', 'x86'];
const NATIVE_EXTENSIONS = new Set(['.node', '.dll', '.wasm']);
const SKIP_EXTENSIONS = new Set(['.map', '.md', '.ts', '.mts', '.tsx', '.cts', '.markdown']);
const INSTALL_STAMP = '.mobilework-install-inputs.json';

function archAliases(arch) {
  if (arch === 'x64') return new Set(['x64', 'x86_64', 'amd64']);
  if (arch === 'arm64') return new Set(['arm64', 'aarch64']);
  if (arch === 'ia32') return new Set(['ia32', 'i386', 'x86']);
  return new Set([arch]);
}

export function isForeignPlatformSegment(segment, platform = process.platform, arch = process.arch) {
  const token = segment.toLowerCase();
  const os = PLATFORM_NAMES.find(name => token.includes(name));
  const mentioned = ARCH_TOKENS.find(name => token.includes(name));
  if (!os && !mentioned) return false;
  if (os && os !== platform) return true;
  if (mentioned && !archAliases(arch).has(mentioned)) return true;
  return false;
}

export function isForeignPlatformPath(relativePath, platform = process.platform, arch = process.arch) {
  return relativePath.split(/[/\\]/).some(segment => isForeignPlatformSegment(segment, platform, arch));
}

/** 编译产物运行时仍要 dlopen 的本机文件，以及它们所在目录里的数据文件（如 icudtl.dat）。 */
export function listNativeRuntimeFiles(nodeModules, platform = process.platform, arch = process.arch) {
  const nativeDirs = new Set();
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      const rel = relative(nodeModules, file);
      if (isForeignPlatformPath(rel, platform, arch)) continue;
      if (entry.isDirectory()) walk(file);
      else if (NATIVE_EXTENSIONS.has(extname(entry.name).toLowerCase())) nativeDirs.add(directory);
    }
  };
  walk(nodeModules);
  const files = new Set();
  for (const directory of nativeDirs) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (SKIP_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      files.add(join(directory, entry.name));
    }
    let current = directory;
    while (current !== nodeModules) {
      const manifest = join(current, 'package.json');
      if (existsSync(manifest)) files.add(manifest);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return [...files];
}

export function restoreParkedNodeModules(live, cache) {
  if (!existsSync(join(cache, INSTALL_STAMP)) || existsSync(join(live, INSTALL_STAMP))) return false;
  rmSync(live, { recursive: true, force: true });
  renameSync(cache, live);
  return true;
}

export function parkNodeModules(live, cache) {
  const files = listNativeRuntimeFiles(live);
  if (files.length === 0) throw new Error('编译后的 SDK 宿主没有找到需要随包的本机扩展，已保留完整 node_modules');
  const stage = join(dirname(cache), '.mobile-coder-native-stage');
  rmSync(stage, { recursive: true, force: true });
  for (const file of files) {
    const dest = join(stage, relative(live, file));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(file, dest);
  }
  rmSync(cache, { recursive: true, force: true });
  renameSync(live, cache);
  renameSync(stage, live);
}

export function compiledHostDigest(root, bunVersion, extras = {}) {
  const digest = createHash('sha256');
  for (const file of MOBILE_CODER_RUNTIME_FILES) {
    digest.update(file).update('\0').update(readFileSync(join(root, file)));
  }
  const dependencies = json(join(root, 'package.json')).dependencies ?? {};
  for (const spec of Object.values(dependencies).filter(spec => typeof spec === 'string' && spec.startsWith('file:')).sort()) {
    for (const file of localDependencyFiles(resolve(root, spec.slice('file:'.length)))) {
      digest.update(relative(root, file)).update('\0').update(readFileSync(file));
    }
  }
  digest.update('\0bun\0').update(bunVersion);
  digest.update('\0compile\0').update(MOBILE_CODER_HOST_COMPILE_ARGS.join('\0'));
  digest.update('\0pdfjs-cmap\0').update('shipped-beside-host-v1');
  digest.update('\0canvas\0').update(extras.canvasVersion ?? '');
  digest.update('\0pdf-skill\0').update('bundled-canvas-v1');
  digest.update('\0libc\0').update(extras.libc ?? '');
  return digest.digest('hex');
}

const CANVAS_RUNTIME_FILES = ['package.json', 'index.js', 'js-binding.js', 'geometry.js', 'load-image.js', 'node-canvas.js'];

export function findCanvasPackage(nodeModules) {
  if (!nodeModules || !existsSync(nodeModules)) return;
  const candidates = [join(nodeModules, '@napi-rs/canvas')];
  const pnpm = join(nodeModules, '.pnpm');
  if (existsSync(pnpm)) {
    for (const entry of readdirSync(pnpm)) {
      if (entry.startsWith('@napi-rs+canvas@')) candidates.push(join(pnpm, entry, 'node_modules/@napi-rs/canvas'));
    }
  }
  return candidates.find(dir => existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'index.js')));
}

export function readCanvasVersion(nodeModules) {
  const dir = findCanvasPackage(nodeModules);
  if (!dir) throw new Error('SDK 依赖里没有 @napi-rs/canvas，无法打包 PDF 渲染');
  const version = json(join(dir, 'package.json')).version;
  if (typeof version !== 'string' || !version.trim()) throw new Error('SDK 依赖里的 @napi-rs/canvas 没有版本号');
  return version.trim();
}

export function stageCanvasRuntime(live, cache) {
  const source = findCanvasPackage(cache) || findCanvasPackage(live);
  if (!source) throw new Error('SDK 依赖里没有 @napi-rs/canvas，无法打包 PDF 渲染');
  const dest = join(live, '@napi-rs', 'canvas');
  mkdirSync(dest, { recursive: true });
  for (const name of CANVAS_RUNTIME_FILES) {
    const file = join(source, name);
    if (!existsSync(file)) throw new Error(`canvas 运行时缺少 ${name}`);
    copyFileSync(file, join(dest, name));
  }
  return dest;
}

export function hostLibc(platform = process.platform) {
  if (platform !== 'linux') return undefined;
  if (['/lib/ld-musl-x86_64.so.1', '/lib/ld-musl-aarch64.so.1'].some(file => existsSync(file))) return 'musl';
  return 'glibc';
}

const CANVAS_LOOKUP = [
  'export async function ensureCanvas(onProgress?: (msg: string) => void): Promise<CanvasReady> {',
  '  const shipped = process.env.MOBILE_CODER_CANVAS_DIR?.trim()',
  '  if (shipped && fs.existsSync(path.join(shipped, "index.js"))) {',
  '    const native = process.env.MOBILE_CODER_CANVAS_NATIVE?.trim()',
  '    if (native) process.env.NAPI_RS_NATIVE_LIBRARY_PATH = native',
  '    return { ok: true, entry: path.join(shipped, "index.js") }',
  '  }',
].join('\n');

const PDF_RENDER_SKILL_CLAIMS = [
  [
    '- 首次使用 vision/auto 视觉渲染时，工具会自动按需下载 PDF 视觉渲染组件\n  （@napi-rs/canvas，约 37MB，缓存于用户目录，后续复用）。下载需要联网。\n  若下载失败，工具会自动降级为拆页 PDF 供多模态模型阅读，不影响文本提取。',
    '- 视觉渲染组件已随应用安装，不需要联网下载。若组件无法加载，工具会自动降级为拆页 PDF 供多模态模型阅读，不影响文本提取。',
  ],
  [
    '- Rendering requires @napi-rs/canvas: in dev it ships via node_modules; in the packaged build it is downloaded on first use (~37MB, cached for reuse) and requires network.',
    '- Rendering uses the installed @napi-rs/canvas and does not download on first use.',
  ],
];

export function patchPdfRenderSkill(engineRoot) {
  const file = join(engineRoot, 'src/skill/builtin/pdf.ts');
  const source = readFileSync(file, 'utf8');
  if (!PDF_RENDER_SKILL_CLAIMS.some(([from]) => source.includes(from))) return false;
  let next = source;
  for (const [from, to] of PDF_RENDER_SKILL_CLAIMS) {
    if (!next.includes(from)) throw new Error('PDF 技能文案补丁找不到原文');
    next = next.replace(from, to);
  }
  writeFileSync(file, next);
  return true;
}

export function patchCanvasLookup(engineRoot) {
  const file = join(engineRoot, 'src/util/canvas-native.ts');
  const source = readFileSync(file, 'utf8');
  if (source.includes('MOBILE_CODER_CANVAS_DIR')) return false;
  const pattern = /export async function ensureCanvas\(onProgress\?: \(msg: string\) => void\): Promise<CanvasReady> \{\r?\n/;
  if (!pattern.test(source)) throw new Error('canvas 补丁找不到插入点');
  writeFileSync(file, source.replace(pattern, `${CANVAS_LOOKUP}\n`));
  return true;
}

export function findPdfjsCmapDir(nodeModules) {
  const candidates = [
    join(nodeModules, 'pdfjs-dist', 'cmaps'),
    join(nodeModules, '.pnpm', 'node_modules', 'pdfjs-dist', 'cmaps'),
  ];
  const pnpm = join(nodeModules, '.pnpm');
  if (existsSync(pnpm)) {
    for (const entry of readdirSync(pnpm)) {
      if (entry.startsWith('pdfjs-dist@')) candidates.push(join(pnpm, entry, 'node_modules', 'pdfjs-dist', 'cmaps'));
    }
  }
  return candidates.find(dir => existsSync(dir) && readdirSync(dir).some(name => name.endsWith('.bcmap')));
}

export function stagePdfjsCmaps(root) {
  const source = findPdfjsCmapDir(join(root, 'node_modules'));
  if (!source) throw new Error('SDK 依赖里没有 pdfjs 字符映射，无法打包中日韩 PDF 解码');
  const dest = join(root, 'pdfjs-cmaps');
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(source)) {
    if (!name.endsWith('.bcmap')) continue;
    copyFileSync(join(source, name), join(dest, name));
  }
  const digest = createHash('sha256');
  for (const name of readdirSync(dest).filter(name => name.endsWith('.bcmap')).sort()) {
    digest.update(name).update('\0').update(readFileSync(join(dest, name)));
  }
  const stamp = join(root, 'pdfjs-cmaps.sha256');
  writeFileSync(stamp, `${digest.digest('hex')}\n`);
  return stamp;
}

const PDFJS_CMAP_LOOKUP = [
  'function getPdfjsCMapDir() {',
  '  const shipped = process.env.MOBILE_CODER_PDFJS_CMAP_DIR?.trim()',
  '  if (shipped && fs.existsSync(shipped)) {',
  '    const normalized = shipped.replace(/\\\\/g, "/")',
  '    return normalized.endsWith("/") ? normalized : normalized + "/"',
  '  }',
  '  const entry = resolvePdfjsEntry()',
].join('\n');

export function patchPdfjsCmapLookup(engineRoot) {
  const file = join(engineRoot, 'src/util/pdfjs-runtime.ts');
  const source = readFileSync(file, 'utf8');
  if (source.includes('MOBILE_CODER_PDFJS_CMAP_DIR')) return false;
  const pattern = /function getPdfjsCMapDir\(\) \{\r?\n  const entry = resolvePdfjsEntry\(\)/;
  if (!pattern.test(source)) throw new Error('pdfjs 字符映射补丁找不到插入点');
  writeFileSync(file, source.replace(pattern, PDFJS_CMAP_LOOKUP));
  return true;
}

// 默认不读磁盘上的 package.json。外部插件（例如 venusguard）在编译产物里 import 自己的依赖时会找不到包。
export const MOBILE_CODER_HOST_COMPILE_ARGS = [
  'build', 'serve.ts', '--compile', '--packages=bundle', '--sourcemap=none', '--compile-autoload-package-json',
];

export function shouldReuseCompiledHost(outfile, digestFile, digest) {
  if (!existsSync(outfile) || !existsSync(digestFile)) return false;
  return readFileSync(digestFile, 'utf8').trim() === digest;
}

export function hostTargetTriple(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  if (platform === 'win32') return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  return undefined;
}

export function assertCompileHostMatchesTarget(env = process.env, platform = process.platform, arch = process.arch) {
  const requested = (env.TAURI_ENV_TARGET_TRIPLE || env.CARGO_CFG_TARGET_TRIPLE || env.TARGET || '').trim();
  if (!requested) return;
  const host = hostTargetTriple(platform, arch);
  if (requested !== host) {
    throw new Error(`SDK 宿主只能在目标架构的机器上编译：当前是 ${host}，请求的是 ${requested}`);
  }
}

function compileMobileCoderHost({ bun, root, bunVersion }) {
  const outfile = join(root, MOBILE_CODER_HOST_BINARY);
  const digestFile = `${outfile}.digest`;
  const canvasVersion = readCanvasVersion(join(root, 'node_modules'));
  const libc = hostLibc();
  const digest = compiledHostDigest(root, bunVersion, { canvasVersion, libc });
  if (shouldReuseCompiledHost(outfile, digestFile, digest)) return outfile;
  const args = [...MOBILE_CODER_HOST_COMPILE_ARGS, '--define', `MOBILE_CODER_CANVAS_VERSION=${JSON.stringify(canvasVersion)}`];
  if (libc) args.push('--define', `MOBILE_CODER_LIBC=${JSON.stringify(libc)}`);
  args.push('--outfile', outfile);
  const result = spawnSync(bun, args, {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`编译 SDK 宿主失败（exit ${result.status}）`);
  writeFileSync(digestFile, `${digest}\n`);
  return outfile;
}

/**
 * 随包交付的运行时文件白名单：既是复制清单，也是 manifest.hashes 的校验清单——
 * 两处分开维护过一次，pnpm-workspace.yaml 被复制却漏出校验（2026-10-14 评审）。
 */
export const MOBILE_CODER_RUNTIME_FILES = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'serve.ts', 'compat-config.mjs',
  'engine-config-compat.mjs', 'engine-config-preload.mjs', 'skill-policy-runtime.mjs', 'model-config-runtime.mjs', 'patch-sandbox-identity.mjs', 'patch-plan-exit-confirmation.mjs',
  'mobile-coder-engine-request-context.patch', 'mobile-coder-plugin-request-context.patch',
];

export function assertMobileCoderBundle(resources, platform = process.platform, arch = process.arch, buildEnv) {
  const root = join(resources, 'mobile-coder-runtime');
  const manifest = json(join(root, 'manifest.json'));
  if (manifest.engineProvider !== 'mobile-coder' || manifest.platform !== platform || manifest.arch !== arch) {
    throw new Error('SDK 发布资源与目标平台或引擎选择不一致');
  }
  for (const [file, expected] of Object.entries(manifest.hashes)) {
    if (hash(join(resources, file)) !== expected) throw new Error(`SDK 发布资源哈希不一致: ${file}`);
  }
  assertPortableTree(join(root, 'node_modules'));
  const compiledHost = manifest.entry === MOBILE_CODER_HOST_BINARY;
  for (const [name, version] of Object.entries(manifest.packages)) {
    const packageJson = join(root, 'node_modules', name, 'package.json');
    // 编译后纯脚本包已从发布目录裁掉，版本在打包前对完整依赖树核对过。
    if (!existsSync(packageJson)) {
      if (compiledHost) continue;
      throw new Error(`SDK 版本不一致: ${name}`);
    }
    if (json(packageJson).version !== version) throw new Error(`SDK 版本不一致: ${name}`);
  }
  if (platform === 'win32' || platform === 'linux') {
    if (manifest.sandbox?.bundled !== true || manifest.sandbox.path !== mobileCoderSandboxBundlePath(platform, arch) || manifest.sandbox.protectionVerified !== false) throw new Error('Windows/Linux SDK 发布资源必须包含沙箱供方包，不能冒充沙箱已生效');
    assertMobileCoderSandboxBundle(resources, platform, arch, buildEnv);
    if (hash(join(resources, manifest.sandbox.path, 'manifest.json')) !== manifest.sandbox.manifestSha256) throw new Error('沙箱发布清单哈希不一致');
  }
  return manifest;
}
export function prepareMobileCoderBundle({ resources = join(repoRoot, 'apps/desktop/resources'), bun = process.env.MOBILEWORK_BUN_BIN || 'bun' } = {}) {
  const constants = json(join(repoRoot, 'constants.json'));
  const disk = statfsSync(existsSync(resources) ? resources : dirname(resources));
  if (disk.bavail * disk.bsize < 2 * 1024 ** 3) throw new Error('SDK 发布准备至少需要 2 GiB 可用空间；请释放构建盘空间后重试');
  const source = join(repoRoot, 'vendor/mobile-coder-runtime');
  const root = join(resources, 'mobile-coder-runtime');
  // hardlink 是普通文件，安装器复制后独立；拒绝会指回工作树的符号链接。
  // 只复制发布白名单，禁止把测试脚本、账号配置及日志带入安装包。
  mkdirSync(root, { recursive: true });
  // 发布目录可复用上次构建，清掉已退役的预算补丁，避免旧文件继续随包交付。
  rmSync(join(root, 'patch-context-budget.mjs'), { force: true });
  mkdirSync(join(resources, 'mobile-coder'), { recursive: true });
  const nodeModules = join(root, 'node_modules');
  const nodeModulesCache = join(resources, '.mobile-coder-node-modules');
  rmSync(join(resources, '.mobile-coder-native-stage'), { recursive: true, force: true });
  // 上次打包把完整依赖挪去缓存，只留本机扩展。装依赖前先搬回来，避免每次重装三万个文件。
  restoreParkedNodeModules(nodeModules, nodeModulesCache);
  const pkg = json(join(source, 'package.json'));
  for (const file of MOBILE_CODER_RUNTIME_FILES) copyFileSync(join(source, file), join(root, file));
  const localDirectories = copyRuntimeLocalDependencies(source, root, pkg.dependencies);
  const installExitCode = installMobileCoderDependencies({ cwd: root, production: true });
  if (installExitCode !== 0) throw new Error(`独立 SDK 发布依赖安装失败（exit ${installExitCode}）`);
  assertPortableTree(join(root, 'node_modules'));
  const probe = spawnSync(bun, ['-e', 'console.log(JSON.stringify({exe:process.execPath,version:Bun.version,platform:process.platform,arch:process.arch}))'], { encoding: 'utf8' });
  if (probe.status !== 0) throw new Error('无法运行 Bun；请设置 MOBILEWORK_BUN_BIN');
  const runtime = JSON.parse(probe.stdout.trim());
  const [major, minor, patch] = runtime.version.split('.').map(Number);
  if (major < 1 || (major === 1 && (minor < 3 || (minor === 3 && patch < 14)))) throw new Error('Bun 必须 >=1.3.14');
  if (runtime.platform !== process.platform || runtime.arch !== process.arch) throw new Error('Bun 与构建平台不一致');
  assertCompileHostMatchesTarget();
  stagePdfjsCmaps(root);
  patchPdfjsCmapLookup(join(root, 'node_modules/@mobile-coder/engine'));
  patchCanvasLookup(join(root, 'node_modules/@mobile-coder/engine'));
  patchPdfRenderSkill(join(root, 'node_modules/@mobile-coder/engine'));
  const bunFile = `sidecars/bun${process.platform === 'win32' ? '.exe' : ''}`;
  mkdirSync(join(resources, 'sidecars'), { recursive: true });
  const bundledBun = join(resources, bunFile);
  if (!existsSync(bundledBun)) {
    try { linkSync(runtime.exe, bundledBun); } catch { copyFileSync(runtime.exe, bundledBun); }
  } else if (hash(runtime.exe) !== hash(bundledBun)) {
    // 旧目标可能是硬链接；替换目录项，不能原地覆写用户的源运行时。
    copyFileSync(runtime.exe, `${bundledBun}.tmp`);
    renameSync(`${bundledBun}.tmp`, bundledBun);
  }
  compileMobileCoderHost({ bun, root, bunVersion: runtime.version });
  const hostFile = `mobile-coder-runtime/${MOBILE_CODER_HOST_BINARY}`;
  const files = [...MOBILE_CODER_RUNTIME_FILES.map(file => `mobile-coder-runtime/${file}`), 'mobile-coder-runtime/pdfjs-cmaps.sha256', bunFile, hostFile, `${hostFile}.digest`];
  const packages = {};
  for (const name of Object.keys(pkg.dependencies)) {
    packages[name] = json(join(root, 'node_modules', name, 'package.json')).version;
  }
  discardStagedFileArchives(root, pkg.dependencies);
  const sandbox = prepareMobileCoderSandboxBundle({ resources });
  const manifest = { schemaVersion: 1, engineProvider: 'mobile-coder', platform: process.platform, arch: process.arch, entry: MOBILE_CODER_HOST_BINARY, bun: bunFile, bunVersion: runtime.version, packages, sandbox, hashes: Object.fromEntries(files.map(file => [file, hash(join(resources, file))])) };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2));
  assertMobileCoderBundle(resources);
  // 完整依赖移入缓存前生成预置；缓存目录不再具备原来的模块解析路径。
  const seed = spawnSync(process.execPath, [join(import.meta.dirname, 'prepare-opencode-plugin-seed.mjs'),
    '--runtime-dir', root, '--outdir', join(resources, 'opencode-plugin-seed')], { stdio: 'inherit' });
  if (seed.error || seed.status !== 0) throw new Error('当前引擎离线依赖预置失败', { cause: seed.error });
  parkNodeModules(nodeModules, nodeModulesCache);
  stageCanvasRuntime(nodeModules, nodeModulesCache);
  for (const directory of localDirectories) rmSync(directory, { recursive: true, force: true });
  return manifest;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(prepareMobileCoderBundle(), null, 2));
}
