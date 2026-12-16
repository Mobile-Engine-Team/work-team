import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLinuxCoderSandboxBundle, linuxSandboxBundlePath, prepareLinuxCoderSandboxBundle } from './prepare-linux-coder-sandbox.mjs';
import { normalizeEnvName } from './desktop-env-file.cjs';
import { sandboxProduct } from './sandbox-product.mjs';
import identity from '../electron/app-identity.cjs';

export const MOBILE_CODER_SANDBOX_VERSION = '2.5.4.0';
export const MOBILE_CODER_SANDBOX_BUNDLE_PATH = 'mobile-coder-sandbox/win32-x64';
export const mobileCoderSandboxBundlePath = (platform, arch) => platform === 'linux' ? linuxSandboxBundlePath(arch) : MOBILE_CODER_SANDBOX_BUNDLE_PATH;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
function supplierFiles(product) {
  const name = product.windows;
  return [
    'files.json', 'install.bat', `${name}Install.exe`, `${name}InstallCore.dll`, 'msvcp140.dll', 'vcruntime140.dll', 'version.json',
    ...['cache.db', 'config.json', `${name}.exe`, `${name}Core.dll`, `${product.driver}.dll`, `${name}Monitor.exe`,
      'MSBoxSm2.dll', 'msbx_rules.db', 'msvcp140.dll', 'selfcheck.data', 'vcruntime140.dll', 'zlib.dll',
      `driver/x64/${product.driver}.sys`, `driver/x86/${product.driver}.sys`,
    ].map(file => `${name}/${file}`),
  ];
}
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function treeFiles(root, prefix = '') {
  if (lstatSync(root).isSymbolicLink()) throw new Error('沙箱发布资源不允许符号链接');
  const result = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const stat = lstatSync(join(root, name));
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`沙箱发布资源必须是普通文件或目录: ${name}`);
    if (stat.isDirectory()) result.push(...treeFiles(root, name));
    else result.push(name);
  }
  return result.sort();
}

function assertSupplierTree(root, expectedFiles) {
  const actual = treeFiles(root);
  if (JSON.stringify(actual) !== JSON.stringify([...expectedFiles].sort())) throw new Error('沙箱供方资源文件清单不完整或包含未知文件');
  if (json(join(root, 'version.json')).version !== MOBILE_CODER_SANDBOX_VERSION) throw new Error('沙箱供方资源版本不一致');
  // 供方用户态程序是 x86；Windows x64 的内核驱动必须是 x64，不能凭目录名判断。
  for (const file of actual.filter(file => /\.(exe|dll|sys)$/.test(file))) {
    const machine = file.includes('/driver/x64/') ? 0x8664 : 0x14c;
    const bytes = readFileSync(join(root, file));
    const offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : bytes.length;
    if (offset + 6 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== machine) throw new Error(`沙箱 PE 平台不一致: ${file}`);
  }
  return actual;
}

export function resolveMobileCoderSandboxSource({ source = process.env.MOBILEWORK_SANDBOX_SOURCE, root = repoRoot, buildEnv = process.env.MOBILEWORK_ENV } = {}) {
  if (source) {
    const selected = resolve(source);
    if (!existsSync(selected)) throw new Error(`MOBILEWORK_SANDBOX_SOURCE 不存在: ${selected}`);
    return selected;
  }
  const product = sandboxProduct(buildEnv);
  const selected = join(root, `vendor/mobile-coder-sandbox/${product.windowsSource}-${MOBILE_CODER_SANDBOX_VERSION}/sandbox`);
  if (!existsSync(selected)) throw new Error(`缺少分支内沙箱供方资源: ${selected}；请检查仓库文件是否完整`);
  return selected;
}

export function assertMobileCoderSandboxBundle(resources, platform = process.platform, arch = process.arch, buildEnv) {
  if (platform === 'linux') return assertLinuxCoderSandboxBundle(resources, arch, buildEnv);
  if (platform !== 'win32' || arch !== 'x64') throw new Error('当前沙箱供方包仅支持 Windows x64 发布');
  const root = join(resources, MOBILE_CODER_SANDBOX_BUNDLE_PATH);
  const manifest = json(join(root, 'manifest.json'));
  if (!['prod', 'uat'].includes(manifest.buildEnv)) throw new Error('沙箱发布环境缺失或不受支持');
  if (buildEnv !== undefined && manifest.buildEnv !== buildEnv) throw new Error('沙箱发布环境与桌面构建环境不一致，请重新准备资源');
  const product = sandboxProduct(manifest.buildEnv);
  const bundledFiles = supplierFiles(product);
  if (manifest.schemaVersion !== 1 || manifest.platform !== platform || manifest.arch !== arch || manifest.version !== MOBILE_CODER_SANDBOX_VERSION || manifest.protectionVerified !== false || manifest.requiresAdministrator !== true || manifest.installer !== `sandbox/${product.windows}Install.exe` || manifest.backendProcess !== `${product.windows}.exe` || manifest.driver !== product.driver || manifest.endpoint !== `127.0.0.1:${product.port}`) throw new Error('沙箱发布清单与目标平台、版本或保护状态不一致');
  const actual = assertSupplierTree(join(root, 'sandbox'), bundledFiles);
  if (!manifest.hashes || JSON.stringify(Object.keys(manifest.hashes).sort()) !== JSON.stringify(actual)) throw new Error('沙箱发布哈希清单不完整');
  for (const file of actual) {
    if (hash(join(root, 'sandbox', file)) !== manifest.hashes[file]) throw new Error(`沙箱发布资源哈希不一致: ${file}`);
  }
  return manifest;
}

export function prepareMobileCoderSandboxBundle({ resources = join(repoRoot, 'apps/desktop/resources'), source, platform = process.platform, arch = process.arch, buildEnv = process.env.MOBILEWORK_ENV } = {}) {
  buildEnv = normalizeEnvName(buildEnv);
  if (platform === 'linux') return prepareLinuxCoderSandboxBundle({ resources, source, arch, buildEnv });
  if (platform !== 'win32') return { bundled: false, reason: '当前平台未提供沙箱运行资源' };
  if (arch !== 'x64') throw new Error('当前沙箱供方包仅支持 Windows x64 发布');
  const product = sandboxProduct(buildEnv);
  const bundledFiles = supplierFiles(product);
  const supplied = resolveMobileCoderSandboxSource({ source, buildEnv });
  assertSupplierTree(supplied, bundledFiles);
  const root = resolve(resources, MOBILE_CODER_SANDBOX_BUNDLE_PATH);
  const sourceRelative = relative(supplied, root);
  if (sourceRelative === '' || (!isAbsolute(sourceRelative) && sourceRelative.split(sep)[0] !== '..')) throw new Error('沙箱发布目录不能放在供方原始目录内部');
  if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error('沙箱发布目录不允许符号链接');
  mkdirSync(dirname(root), { recursive: true });
  const staging = mkdtempSync(`${root}.staging-`);
  for (const file of bundledFiles) {
    const destination = join(staging, 'sandbox', file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(supplied, file), destination);
  }
  const manifest = {
    schemaVersion: 1, version: MOBILE_CODER_SANDBOX_VERSION, platform, arch, buildEnv,
    installer: `sandbox/${product.windows}Install.exe`, backendProcess: `${product.windows}.exe`, driver: product.driver,
    endpoint: `127.0.0.1:${product.port}`, requiresAdministrator: true, protectionVerified: false,
    hashes: Object.fromEntries(bundledFiles.map(file => [file, hash(join(staging, 'sandbox', file))])),
  };
  writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  assertSupplierTree(join(staging, 'sandbox'), bundledFiles);
  const previous = `${root}.previous`;
  if (existsSync(previous)) throw new Error(`发现未清理的沙箱发布备份，请先核查: ${previous}`);
  if (existsSync(root)) renameSync(root, previous);
  renameSync(staging, root);
  assertMobileCoderSandboxBundle(resources, platform, arch);
  if (existsSync(previous)) rmSync(previous, { recursive: true });
  return { bundled: true, path: MOBILE_CODER_SANDBOX_BUNDLE_PATH, version: manifest.version, manifestSha256: hash(join(root, 'manifest.json')), protectionVerified: false };
}

export function materializeSandboxInstallerFlag({ desktopRoot, platform, arch, buildEnv = process.env.MOBILEWORK_ENV }) {
  const enabled = platform === 'win32' && arch === 'x64';
  const output = join(desktopRoot, 'build', 'installer-sandbox.nsh');
  mkdirSync(dirname(output), { recursive: true });
  const product = sandboxProduct(buildEnv);
  const app = identity.resolveAppIdentity({ buildEnv: product.buildEnv });
  writeFileSync(output, '; 由 electron-before-pack.cjs 生成，发布引擎选择是唯一依据。\n' + (enabled ? `!define MW_CODER_SANDBOX_ENABLED\n!define MW_SANDBOX_PRODUCT "${product.windows}"\n!define MW_SANDBOX_DRIVER "${product.driver}"\n!define MW_SANDBOX_APP_NAME "${app.productName}"\n` : ''));
  if (platform === 'linux') {
    const resources = join(desktopRoot, 'resources/mobile-coder-sandbox');
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, 'linux-engine-provider'), 'mobile-coder\n');
  }
  return enabled;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(prepareMobileCoderSandboxBundle(), null, 2));
