import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeEnvName } from './desktop-env-file.cjs';
import { sandboxProduct } from './sandbox-product.mjs';

export const LINUX_SANDBOX_VERSION = '2.5.4.0';
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
function packageFiles(product) {
  const archive = `${product.linux}-${LINUX_SANDBOX_VERSION}.tar.gz`;
  return ['install.sh', archive, `${archive}.md5`];
}
const digest = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
const hash = file => digest(readFileSync(file));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
export function linuxSandboxBundlePath(arch) {
  if (!['x64', 'arm64'].includes(arch)) throw new Error(`Linux 沙箱不支持架构: ${arch}`);
  return `mobile-coder-sandbox/linux-${arch}`;
}
function regularFiles(root, expected) {
  if (lstatSync(root).isSymbolicLink()) throw new Error('Linux 沙箱目录不能是链接');
  const actual = readdirSync(root).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...expected].sort())) throw new Error('Linux 沙箱文件清单不完整或存在未知文件');
  for (const name of actual) {
    const stat = lstatSync(join(root, name));
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Linux 沙箱必须是普通文件: ${name}`);
  }
}
function verifyHashes(root, hashes, names) {
  if (JSON.stringify(Object.keys(hashes).sort()) !== JSON.stringify([...names].sort())) throw new Error('Linux 沙箱哈希清单不完整');
  for (const name of names) if (hash(join(root, name)) !== hashes[name]) throw new Error(`Linux 沙箱 SHA-256 不一致: ${name}`);
}
function verifyArchive(root, arch, product) {
  const name = product.linux;
  const archive = packageFiles(product)[1];
  const binaries = [name, `${name}-updater`, `${name}-daemon`, `${name}-preload.so`];
  const members = ['manifest.json', ...binaries, 'sandbox.conf', `${name}.service`, 'policy.json', 'tsbx_rules.json', 'config.json', 'preload.conf', 'enable-preload.sh', 'disable-preload.sh'];
  linuxSandboxBundlePath(arch);
  const file = join(root, archive);
  if (digest(readFileSync(file), 'md5') !== readFileSync(`${file}.md5`, 'utf8').trim()) throw new Error('Linux 沙箱原包 MD5 不一致');
  const tar = args => {
    const result = spawnSync('tar', args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(`无法校验 Linux 沙箱归档: ${result.error || result.stderr}`);
    return result.stdout;
  };
  const names = tar(['-tzf', file]).toString().trim().split(/\r?\n/).sort();
  if (JSON.stringify(names) !== JSON.stringify([...members].sort())) throw new Error('Linux 沙箱归档成员清单不一致');
  if (tar(['-tvzf', file]).toString().trim().split(/\r?\n/).some(line => !line.startsWith('-'))) throw new Error('Linux 沙箱归档包含链接或非普通文件');
  const content = name => tar(['-xOzf', file, name]);
  const manifest = JSON.parse(content('manifest.json'));
  if (manifest.version !== LINUX_SANDBOX_VERSION || JSON.stringify(manifest.files.map(item => item.path).sort()) !== JSON.stringify(members.filter(name => name !== 'manifest.json').sort())) throw new Error('Linux 沙箱内部版本或清单不一致');
  const config = JSON.parse(content('config.json'));
  if (config.grpc_port !== product.port || config.product_version !== LINUX_SANDBOX_VERSION) throw new Error('Linux 沙箱服务端口或配置版本不一致');
  if (!readFileSync(join(root, 'install.sh'), 'utf8').includes(`PRODUCT="${name}"`)) throw new Error('Linux 沙箱安装器产品身份不一致');
  for (const entry of manifest.files) {
    const bytes = content(entry.path);
    if (digest(bytes, 'md5') !== entry.md5) throw new Error(`Linux 沙箱内部 MD5 不一致: ${entry.path}`);
    if (binaries.includes(entry.path)) {
      if (bytes.length < 20 || bytes.subarray(0, 4).toString('hex') !== '7f454c46' || bytes[4] !== 2 || bytes[5] !== 1 || bytes.readUInt16LE(18) !== (arch === 'x64' ? 62 : 183)) throw new Error(`Linux 沙箱 ELF 架构错误: ${entry.path}`);
    }
  }
}
export function assertLinuxCoderSandboxBundle(resources, arch, buildEnv) {
  const root = join(resources, linuxSandboxBundlePath(arch));
  const manifest = json(join(root, 'manifest.json'));
  if (!['prod', 'uat'].includes(manifest.buildEnv)) throw new Error('Linux 沙箱发布环境缺失或不受支持');
  if (buildEnv !== undefined && manifest.buildEnv !== buildEnv) throw new Error('沙箱发布环境与桌面构建环境不一致，请重新准备资源');
  const product = sandboxProduct(manifest.buildEnv);
  const bundledFiles = [...packageFiles(product), 'setup.sh'];
  regularFiles(root, [...bundledFiles, 'manifest.json', 'SHA256SUMS']);
  const endpoint = `127.0.0.1:${product.port}`;
  if (manifest.schemaVersion !== 1 || manifest.platform !== 'linux' || manifest.arch !== arch || manifest.version !== LINUX_SANDBOX_VERSION || manifest.installer !== 'setup.sh' || manifest.service !== `${product.linux}.service` || manifest.endpoint !== endpoint || manifest.requiresAdministrator !== true || manifest.protectionVerified !== false) throw new Error('Linux 沙箱发布清单不一致');
  verifyHashes(root, manifest.hashes, bundledFiles);
  const sums = bundledFiles.map(name => `${manifest.hashes[name]}  ${name}\n`).join('');
  if (readFileSync(join(root, 'SHA256SUMS'), 'utf8') !== sums) throw new Error('Linux 沙箱安装校验清单不一致');
  verifyArchive(root, arch, product);
  return manifest;
}
export function prepareLinuxCoderSandboxBundle({ resources, source, arch, buildEnv = process.env.MOBILEWORK_ENV }) {
  buildEnv = normalizeEnvName(buildEnv);
  const product = sandboxProduct(buildEnv);
  const suppliedFiles = packageFiles(product);
  const bundledFiles = [...suppliedFiles, 'setup.sh'];
  const path = linuxSandboxBundlePath(arch);
  const supplied = resolve(source || process.env.MOBILEWORK_SANDBOX_SOURCE || join(repoRoot, `vendor/mobile-coder-sandbox/${product.linux}-${LINUX_SANDBOX_VERSION}-${arch === 'x64' ? 'x86_64' : 'aarch64'}`));
  regularFiles(supplied, [...suppliedFiles, 'SHA256SUMS.json']);
  verifyHashes(supplied, json(join(supplied, 'SHA256SUMS.json')), suppliedFiles);
  verifyArchive(supplied, arch, product);
  const root = resolve(resources, path);
  if (root === supplied || root.startsWith(supplied + '/') || root.startsWith(supplied + '\\')) throw new Error('Linux 沙箱输出不能位于原包内部');
  if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error('Linux 沙箱输出不能是链接');
  mkdirSync(dirname(root), { recursive: true });
  const staging = mkdtempSync(root + '.staging-');
  for (const name of suppliedFiles) copyFileSync(join(supplied, name), join(staging, name));
  copyFileSync(join(repoRoot, 'apps/desktop/scripts/install-coder-sandbox-linux.sh'), join(staging, 'setup.sh'));
  const manifest = { schemaVersion: 1, platform: 'linux', arch, buildEnv, version: LINUX_SANDBOX_VERSION, installer: 'setup.sh', service: `${product.linux}.service`, endpoint: `127.0.0.1:${product.port}`, requiresAdministrator: true, protectionVerified: false, hashes: Object.fromEntries(bundledFiles.map(name => [name, hash(join(staging, name))])) };
  writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(staging, 'SHA256SUMS'), bundledFiles.map(name => `${manifest.hashes[name]}  ${name}\n`).join(''));
  const previous = root + '.previous';
  if (existsSync(previous)) throw new Error(`请先核查残留沙箱备份: ${previous}`);
  if (existsSync(root)) renameSync(root, previous);
  renameSync(staging, root);
  assertLinuxCoderSandboxBundle(resources, arch);
  if (existsSync(previous)) rmSync(previous, { recursive: true });
  return { bundled: true, path, version: manifest.version, manifestSha256: hash(join(root, 'manifest.json')), protectionVerified: false };
}
