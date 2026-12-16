import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { applySandboxIdentityPatch } from './patch-sandbox-identity.mjs';
import { applyPlanExitConfirmationPatch } from './patch-plan-exit-confirmation.mjs';

const INPUT_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patch-sandbox-identity.mjs', 'patch-plan-exit-confirmation.mjs', 'mobile-coder-engine-request-context.patch', 'mobile-coder-plugin-request-context.patch'];
const INSTALLED_INPUTS = 'node_modules/.mobilework-install-inputs.json';

/** 本地依赖的发布文件集合：归档为单文件，目录包只读取显式发布清单。 */
export function localDependencyFiles(dependency) {
  const collect = file => lstatSync(file).isDirectory()
    ? readdirSync(file).sort().flatMap(name => collect(join(file, name)))
    : [file];
  if (!lstatSync(dependency).isDirectory()) return [dependency];
  const manifest = JSON.parse(readFileSync(join(dependency, 'package.json'), 'utf8'));
  return [...new Set(['package.json', ...manifest.files])].sort().flatMap(file => collect(join(dependency, file)));
}

/**
 * 决定安装结果的输入摘要：清单、锁文件、工作区覆盖，以及每个 `file:` 依赖的原包字节。
 * 供方按同一版本号重出 tarball 时（0.1.2 重建即此情形），锁文件里只有 integrity 变化，
 * pnpm 的「已安装」判定不会因此重新链接，旧内容会静默留在 node_modules 里继续进发布包；
 * 这里自己记一份摘要，变了就先清掉 node_modules 再装。
 */
export function installInputsDigest({ cwd }) {
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const specs = [...Object.values(manifest.dependencies ?? {}), ...Object.values(manifest.optionalDependencies ?? {})];
  const files = [...INPUT_FILES, ...specs.filter(spec => typeof spec === 'string' && spec.startsWith('file:')).map(spec => spec.slice('file:'.length))];
  const digest = createHash('sha256');
  for (const file of [...new Set(files)].sort()) {
    if (!existsSync(join(cwd, file))) continue;
    for (const input of localDependencyFiles(resolve(cwd, file))) {
      digest.update(relative(cwd, input)).update('\0').update(readFileSync(input));
    }
  }
  return digest.digest('hex');
}

function installedInputsDigest(cwd) {
  const stamp = join(cwd, INSTALLED_INPUTS);
  if (!existsSync(stamp)) return undefined;
  try {
    return JSON.parse(readFileSync(stamp, 'utf8')).digest;
  } catch {
    return undefined;
  }
}

/** 输入变化时清掉已安装依赖并返回本次摘要；未变化时返回 undefined，让 pnpm 自己判定是否需要动作。 */
export function resetStaleDependencies({ cwd }) {
  const digest = installInputsDigest({ cwd });
  if (installedInputsDigest(cwd) === digest) return undefined;
  rmSync(join(cwd, 'node_modules'), { recursive: true, force: true });
  return digest;
}

/**
 * 已安装依赖是否落后于当前输入（从未安装、或清单/锁文件/原包字节变过）。
 * 供调用方在真正跑安装前先判一次：dev 启动守卫与打包预检都用它，避免
 * 「同版本号重出包后 node_modules 静默留着旧内容」。
 */
export function hasStaleDependencies({ cwd }) {
  return installedInputsDigest(cwd) !== installInputsDigest({ cwd });
}

function recordInstalledInputs(cwd, digest) {
  mkdirSync(join(cwd, 'node_modules'), { recursive: true });
  writeFileSync(join(cwd, INSTALLED_INPUTS), JSON.stringify({ digest }, null, 2) + '\n');
}

export function installMobileCoderDependencies({ cwd, production = false, env = process.env }) {
  const { packageManager } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const version = /^pnpm@(\d+\.\d+\.\d+)$/.exec(packageManager)?.[1];
  if (!version) throw new Error('SDK package.json 必须声明固定的 pnpm 版本');

  const inherited = env.npm_execpath;
  const pnpmEntry = inherited && /^pnpm(?:\.(?:cjs|mjs|js|exe))?$/i.test(basename(inherited)) ? inherited : undefined;
  const bundledCorepack = join(dirname(process.execPath), 'node_modules/corepack/dist/corepack.js');
  const corepack = env.MOBILEWORK_COREPACK_JS || (!pnpmEntry && existsSync(bundledCorepack) ? bundledCorepack : undefined);
  let command;
  let prefix;
  let shell = false;
  if (corepack) {
    if (!existsSync(corepack)) throw new Error(`MOBILEWORK_COREPACK_JS 指向的 Corepack 不存在: ${corepack}`);
    command = process.execPath;
    prefix = [corepack, packageManager];
  } else if (pnpmEntry) {
    const script = /\.(?:cjs|mjs|js)$/i.test(pnpmEntry);
    command = script ? process.execPath : pnpmEntry;
    prefix = script ? [pnpmEntry] : [];
  } else {
    // Windows 的 PATH 入口通常为 pnpm.cmd；命令和参数均为本模块固定值。
    command = 'pnpm';
    prefix = [];
    shell = process.platform === 'win32';
  }
  const options = { cwd, env: production ? { ...env, CI: 'true' } : env, shell, windowsHide: true };
  const probe = spawnSync(command, [...prefix, '--version'], { ...options, encoding: 'utf8' });
  if (probe.error) throw new Error(`无法运行 ${packageManager}；请安装 pnpm 或设置 MOBILEWORK_COREPACK_JS`, { cause: probe.error });
  if (probe.status !== 0 || probe.stdout.trim() !== version) {
    throw new Error(`SDK 依赖安装要求 ${packageManager}，当前版本检查结果为 ${probe.stdout.trim() || `exit ${probe.status}`}`);
  }
  const args = production
    ? ['install', '--prod', '--frozen-lockfile', '--config.node-linker=hoisted', '--config.package-import-method=hardlink']
    : ['install', '--frozen-lockfile'];
  // 版本校验通过后才动依赖目录：工具链配错时不该清掉现有的安装结果。
  const expectedInputs = resetStaleDependencies({ cwd });
  const result = spawnSync(command, [...prefix, ...args], { ...options, stdio: 'inherit' });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  if (status !== 0) return status;
  applySandboxIdentityPatch(cwd);
  applyPlanExitConfirmationPatch(cwd);
  recordInstalledInputs(cwd, expectedInputs ?? installInputsDigest({ cwd }));
  return status;
}
