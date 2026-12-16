import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { hasStaleDependencies, installInputsDigest } from '../../../vendor/mobile-coder-runtime/install-dependencies.mjs';

const repo = resolve(import.meta.dirname, '../../..');
const parent = join(repo, 'outputs/mc-sdk-dependency-tests');
mkdirSync(parent, { recursive: true });

function fixture(run, { version = '11.4.0', exit = 0 } = {}) {
  const root = mkdtempSync(join(parent, "无 Corepack 中文's #路径-"));
  try {
    const node = join(root, process.platform === 'win32' ? 'node.exe' : 'node');
    try { linkSync(process.execPath, node); } catch { copyFileSync(process.execPath, node); }
    const cli = join(root, 'pnpm.cjs');
    const receipt = join(root, 'receipt.json');
    writeFileSync(cli, `const fs=require('node:fs');
if(process.argv.includes('--version')) console.log(${JSON.stringify(version)});
else { fs.writeFileSync(process.env.MC_TEST_RECEIPT,JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2),ci:process.env.CI})); process.exit(${exit}); }
`);
    // 安装脚本会按输入摘要清理目标 node_modules；这里把它复制进夹具，桩 pnpm 的测试就不会
    // 动到仓库里 vendor 目录的真实依赖（2026-10-16 用真目录跑桩 pnpm 清空过一次）。
    const runtime = join(root, 'runtime');
    mkdirSync(runtime, { recursive: true });
    for (const file of ['setup.mjs', 'install-dependencies.mjs', 'patch-sandbox-identity.mjs', 'patch-plan-exit-confirmation.mjs']) copyFileSync(join(repo, 'vendor/mobile-coder-runtime', file), join(runtime, file));
    const manifest = JSON.stringify({ private: true, packageManager: 'pnpm@11.4.0' });
    writeFileSync(join(root, 'package.json'), manifest);
    writeFileSync(join(runtime, 'package.json'), manifest);
    const env = { ...process.env, npm_execpath: cli, MC_TEST_RECEIPT: receipt };
    delete env.MOBILEWORK_COREPACK_JS;
    run({ root, node, cli, receipt, env, setup: join(runtime, 'setup.mjs') });
  } finally {
    assert.equal(dirname(root), parent);
    rmSync(root, { recursive: true, force: true });
  }
}

test('开发 SDK 安装复用当前 pnpm：Node 旁没有 Corepack 也能运行', () => fixture(({ node, receipt, env, setup }) => {
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')).args, ['install', '--frozen-lockfile']);
}));

test('发布依赖仍使用固定版本、冻结锁文件、生产依赖与可移植布局', () => fixture(({ root, node, receipt, env }) => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@11.4.0' }));
  const entry = join(root, 'release.mjs');
  const helper = pathToFileURL(join(repo, 'vendor/mobile-coder-runtime/install-dependencies.mjs')).href;
  writeFileSync(entry, `import { installMobileCoderDependencies } from ${JSON.stringify(helper)};
process.exitCode = installMobileCoderDependencies({cwd:process.cwd(),production:true});`);
  const result = spawnSync(node, [entry], { cwd: root, env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), {
    cwd: root, ci: 'true', args: ['install', '--prod', '--frozen-lockfile', '--config.node-linker=hoisted', '--config.package-import-method=hardlink'],
  });
}));

test('直接用 Node 启动也可从 PATH 使用 pnpm，无须 Corepack', () => fixture(({ root, node, receipt, env, setup }) => {
  delete env.npm_execpath;
  env.PATH = root;
  if (process.platform === 'win32') {
    writeFileSync(join(root, 'pnpm.cmd'), '@"%~dp0node.exe" "%~dp0pnpm.cjs" %*\r\n');
  } else {
    const entry = join(root, 'pnpm');
    writeFileSync(entry, '#!/usr/bin/env node\n' + readFileSync(join(root, 'pnpm.cjs'), 'utf8'));
    chmodSync(entry, 0o755);
  }
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(receipt));
}));

test('版本错误时在依赖安装前失败', () => fixture(({ node, receipt, env, setup }) => {
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /pnpm@11\.4\.0.*11\.25\.0/);
  assert.equal(existsSync(receipt), false);
}, { version: '11.25.0' }));

test('pnpm 安装失败的真实退出码不会被吞掉', () => fixture(({ node, env, setup }) => {
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 7, result.stdout + result.stderr);
}, { exit: 7 }));

test('同版本号重出的本地原包触发重装，不让发布包沿用旧引擎字节', () => fixture(({ root, node, env }) => {
  const archive = join(root, 'engine-0.1.2.tgz');
  writeFileSync(archive, '重出前');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@11.4.0', dependencies: { '@mobile-coder/engine': 'file:./engine-0.1.2.tgz' } }));
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  const entry = join(root, 'release.mjs');
  const helper = pathToFileURL(join(repo, 'vendor/mobile-coder-runtime/install-dependencies.mjs')).href;
  writeFileSync(entry, `import { installMobileCoderDependencies } from ${JSON.stringify(helper)};
process.exitCode = installMobileCoderDependencies({cwd:process.cwd(),production:true});`);
  const install = () => spawnSync(node, [entry], { cwd: root, env, encoding: 'utf8', timeout: 20000 });
  // 先放一份「上一次构建装进来的内容」，模拟发布资源里已有的依赖目录。
  const installed = join(root, 'node_modules/@mobile-coder/engine/first-install.txt');
  const seed = () => {
    mkdirSync(dirname(installed), { recursive: true });
    writeFileSync(installed, '上一次构建装进来的内容');
  };
  seed();
  assert.equal(install().status, 0);
  assert.equal(existsSync(installed), false, '没有输入摘要时必须重装，不能沿用未知状态的依赖目录');
  seed();
  assert.equal(install().status, 0);
  assert.equal(existsSync(installed), true, '输入未变化时不应重装');
  writeFileSync(archive, '重出后');
  assert.equal(install().status, 0);
  assert.equal(existsSync(installed), false, '原包字节变化后必须重装');
}));

test('输入摘要判定：未安装与输入变化都算落后，供 dev 启动守卫据此重装', () => {
  const root = mkdtempSync(join(parent, 'stale-check-'));
  try {
    const runtime = join(root, 'runtime');
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(runtime, 'package.json'), JSON.stringify({ private: true, packageManager: 'pnpm@11.4.0' }));
    writeFileSync(join(runtime, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    // 从没装过（没有摘要戳）也算落后 —— dev 首次启动走同一条判定。
    assert.equal(hasStaleDependencies({ cwd: runtime }), true);
    const stamp = join(runtime, 'node_modules/.mobilework-install-inputs.json');
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, JSON.stringify({ digest: installInputsDigest({ cwd: runtime }) }));
    assert.equal(hasStaleDependencies({ cwd: runtime }), false, '摘要一致时不重装');
    for (const file of ['mobile-coder-engine-request-context.patch', 'mobile-coder-plugin-request-context.patch']) {
      writeFileSync(join(runtime, file), '请求生命周期契约修订');
      assert.equal(hasStaleDependencies({ cwd: runtime }), true, '源码修订变化必须刷新 SDK 依赖');
      writeFileSync(stamp, JSON.stringify({ digest: installInputsDigest({ cwd: runtime }) }));
    }
    writeFileSync(join(runtime, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n# 原包重出\n');
    assert.equal(hasStaleDependencies({ cwd: runtime }), true, '输入变化后必须重装');
  } finally {
    assert.equal(dirname(root), parent);
    rmSync(root, { recursive: true, force: true });
  }
});

test('保留显式 Corepack 覆盖且传递固定 pnpm 版本', () => fixture(({ node, cli, receipt, env, setup }) => {
  env.MOBILEWORK_COREPACK_JS = cli;
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')).args, ['pnpm@11.4.0', 'install', '--frozen-lockfile']);
}));

test('显式 Corepack 路径错误会报错，不偷偷改用其他入口', () => fixture(({ root, node, receipt, env, setup }) => {
  env.MOBILEWORK_COREPACK_JS = join(root, 'missing-corepack.js');
  const result = spawnSync(node, [setup], { env, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Corepack 不存在/);
  assert.equal(existsSync(receipt), false);
}));
