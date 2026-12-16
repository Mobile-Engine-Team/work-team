import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDashboard, dashboardLines, fitLine, notaryLine } from './mac-signing-dashboard.mjs';
import { createUploadTracker } from './mac-signing-upload.mjs';
import { runPackageWorker } from './mac-signing-process.mjs';
import { defaultNotaryProfile, parseOptions } from './sign-mac-package.mjs';
import { writeArtifactMetadata } from './mac-signing-artifacts.mjs';
const { notarizeMacAppBundle, runNotaryCommand, parseUploadProgress } = createRequire(import.meta.url)('../apps/desktop/scripts/electron-after-sign.cjs');
const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const iso = ms => new Date(ms).toISOString();
const root = resolve('outputs/mac-signing-tests');
function temp(t) {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'dashboard-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir;
}

test('默认企业配置，默认只输出 DMG，显式 ZIP 才生成更新元数据', async t => {
  assert.equal(defaultNotaryProfile, 'mobilework-enterprise');
  assert.ok(!parseOptions([]).zip); assert.ok(parseOptions(['--zip']).zip);
  const dir = temp(t); const dmg = join(dir, 'app.dmg'); writeFileSync(dmg, 'fixture');
  const records = await writeArtifactMetadata(dir, [dmg], '1.0.1');
  assert.deepEqual(records.map(row => row.file), ['app.dmg']);
  assert.ok(existsSync(join(dir, 'SHA256SUMS'))); assert.ok(!existsSync(join(dir, 'latest-mac.yml')));
});

test('进度解析接受回车重绘、分块、不同单位，拒绝不完整及越界百分比', () => {
  const initial = 'Upload progress: 12.34% (1.23 MB of 10 MB)\r';
  assert.deepEqual(parseUploadProgress(initial + 'Upload progress: 20.'), { percent: 12.34 });
  assert.deepEqual(parseUploadProgress(initial + 'Upload progress: 100.00% (1 GB of 1 GB)\r'), { percent: 100 });
  assert.equal(parseUploadProgress('id: ' + id), null);
  assert.equal(parseUploadProgress('Upload progress: 101% (1 of 1)'), null);
});

test('上传真实完成后才进入 Apple 等待；拒绝或上传中断不能显示完成', async () => {
  const phases = [], progress = [], calls = [];
  await notarizeMacAppBundle({ notaryZipPath: 'app.zip', keychainProfile: 'enterprise', stapleTargets: ['app.app'], log: () => {},
    onPhase: value => phases.push(value), onUploadProgress: value => progress.push(value.percent),
    spawnImpl: async (command, args, options) => {
      calls.push(args);
      if (command === '/usr/bin/script') {
        assert.deepEqual(args.slice(0, 3), ['-q', '/dev/null', 'xcrun']);
        assert.ok(args.includes('--progress')); assert.ok(args.includes('--no-wait'));
        const text = `id: ${id}\r\nUpload progress: 50.0% (5 MB of 10 MB)\r`;
        options.onOutput(text); options.onOutput(text);
        assert.deepEqual(phases, ['uploading']);
        return { status: 0, stdout: text + 'Upload progress: 100% (10 MB of 10 MB)\r' };
      }
      if (args[1] === 'wait') assert.deepEqual(phases, ['uploading', 'processing']);
      if (args[0] === 'stapler') assert.equal(phases.at(-1), 'stapling');
      return { status: 0, stdout: 'status: Accepted' };
    },
  });
  assert.deepEqual(phases, ['uploading', 'processing', 'stapling', 'complete']);
  assert.deepEqual(progress, [50, 100]);
  assert.ok(calls.some(args => args[1] === 'info'));
  for (const failAt of ['submit', 'wait', 'info']) {
    const seen = [];
    await assert.rejects(notarizeMacAppBundle({ notaryZipPath: 'app.zip', keychainProfile: 'enterprise', stapleTargets: [], log: () => {}, onPhase: p => seen.push(p),
      spawnImpl: (_cmd, args) => ({ status: args[1] === failAt ? 1 : 0, stdout: args[1] === 'submit' ? `id: ${id}` : 'status: Accepted', stderr: 'failure' }),
    }));
    assert.ok(!seen.includes('complete')); assert.ok(!seen.includes('stapling'));
    if (failAt === 'submit') assert.deepEqual(seen, ['uploading']);
  }
});

test('速度与 ETA 使用进度差值；首条、暂停和重传不编造速度', () => {
  let time = 0; const track = createUploadTracker(10_000_000, { now: () => time });
  assert.equal(track(10).bytesPerSecond, null);
  time = 1000; const next = track(20);
  assert.equal(next.bytesPerSecond, 1_000_000); assert.equal(next.remainingSeconds, 8);
  const row = { label: 'arm64 应用', status: 'uploading', startedAt: iso(0), upload: next };
  assert.match(notaryLine(row, { now: 1000 }), /20\.0% 2\.0\/10\.0 MB 约 1\.0 MB\/s 剩余约 8 秒/);
  assert.match(notaryLine(row, { now: 20000 }), /速度 — 剩余 —/);
  time = 22000; assert.equal(track(5).bytesPerSecond, null);
  assert.match(notaryLine({ ...row, upload: { ...next, percent: 100 } }, { now: 1000 }), /等待上传确认/);
});

test('固定行数、动画、完结耗时和失败状态；窄窗口与控制字符不会破坏面板', () => {
  const manifest = { status: 'running', startedAt: iso(0), jobs: 2,
    packages: [{ label: 'arm64 主应用', source: 'one', status: 'app', startedAt: iso(0) }],
    submissions: [{ key: 'one:app', label: 'arm64 应用', status: 'processing', startedAt: iso(0), phaseStartedAt: iso(1000), timings: { uploading: 1000 } }],
  };
  const first = dashboardLines(manifest, { now: 5000, frame: 0 });
  const second = dashboardLines(manifest, { now: 5100, frame: 1 });
  assert.equal(first.length, second.length); assert.notDeepEqual(first, second);
  Object.assign(manifest.submissions[0], { status: 'complete', finishedAt: iso(5500), timings: { uploading: 1000, processing: 4000, stapling: 500 } });
  const completed = dashboardLines(manifest, { now: 100000 });
  assert.equal(completed.length, first.length); assert.ok(completed.some(line => /✓ arm64 应用.*总 6 秒.*上传 1 秒.*Apple 4 秒/.test(line)));
  assert.equal(fitLine('中文文字 abc', 6), '中文…');
  assert.equal(fitLine('正常\x1b[2J\n文本', 40), '正常 文本');
  const output = new PassThrough(); output.columns = 45; output.rows = 25;
  const chunks = []; output.on('data', text => chunks.push(String(text)));
  const dashboard = createDashboard(manifest, { output, enabled: true, now: () => 5000 });
  output.columns = 35; output.emit('resize'); dashboard.stop(); dashboard.stop();
  assert.equal(output.listenerCount('resize'), 0);
  const text = chunks.join('');
  assert.ok(text.includes('\x1b[?25l')); assert.ok(text.endsWith('\x1b[0m\x1b[?25h\x1b[?1049l'));
});

test('非 TTY 只记录状态变化，不刷动画或输出转义序列', () => {
  const output = new PassThrough(), chunks = []; output.on('data', text => chunks.push(String(text)));
  const row = { label: 'arm64 应用', key: '0:app', status: 'uploading', startedAt: iso(0) };
  const state = { packages: [], submissions: [row] };
  const dashboard = createDashboard(state, { output, enabled: false, now: () => 1000 });
  dashboard.update(); row.status = 'processing'; dashboard.update(); dashboard.stop();
  assert.equal(chunks.length, 2); assert.ok(chunks.every(text => !text.includes('\x1b')));
});

test('子任务阻塞时父进程继续刷新；日志不进入面板；失败和中断都等子任务关闭', async t => {
  const dir = temp(t), fixture = join(dir, 'worker.mjs'), marker = join(dir, 'closed');
  writeFileSync(fixture, `import { writeFileSync } from 'node:fs';
process.on('message', ({ type, job }) => {
 if (type === 'start') {
   console.log('worker log');
   if (job.mode === 'abort') { process.send({type:'ready'}); return; }
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
   if (job.mode === 'failure') { process.exitCode = 1; process.send({type:'error', message:'expected failure'}); }
   else process.send({type:'record', value:{status:'complete'}});
   process.disconnect();
 } else if (type === 'abort') {
   setTimeout(() => {writeFileSync(${JSON.stringify(marker)}, 'done'); process.exitCode=1; process.disconnect();}, 80);
 }
});`);
  let ticks = 0; const timer = setInterval(() => ticks++, 10);
  const base = { logFile: join(dir, 'log'), workerUrl: pathToFileURL(fixture), onEvent: () => {} };
  await runPackageWorker({ index: 0 }, base); clearInterval(timer);
  assert.ok(ticks >= 5); assert.match(readFileSync(base.logFile, 'utf8'), /worker log/);
  await assert.rejects(runPackageWorker({ index: 0, mode: 'failure' }, base), /expected failure/);
  const controller = new AbortController();
  await assert.rejects(runPackageWorker({ index: 0, mode: 'abort' }, { ...base, signal: controller.signal, onEvent: () => controller.abort() }), /提前退出/);
  assert.ok(existsSync(marker));
});

test('macOS PTY 确实启用工具进度、保留退出码，中断后上传子进程退出', { skip: process.platform !== 'darwin' }, async t => {
  const chunks = [];
  const result = await runNotaryCommand('/usr/bin/script', ['-q', '/dev/null', process.execPath, '-e', 'console.log(process.stdout.isTTY ? "Upload progress: 50% (1 MB of 2 MB)" : "hidden"); process.exit(7)'], { onOutput: value => chunks.push(value) });
  assert.equal(result.status, 7); assert.deepEqual(parseUploadProgress(chunks.join('')), { percent: 50 });
  const dir = temp(t), file = join(dir, 'pid'); const controller = new AbortController();
  const promise = runNotaryCommand('/usr/bin/script', ['-q', '/dev/null', process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(file)}, String(process.pid)); console.log('ready'); setInterval(()=>{},1000)`], { signal: controller.signal, onOutput: value => { if (value.includes('ready')) controller.abort(); } });
  const aborted = await promise; assert.equal(aborted.error?.name, 'AbortError');
  const pid = Number(readFileSync(file, 'utf8'));
  for (let i = 0; i < 20; i++) {
    try { process.kill(pid, 0); } catch (error) { assert.equal(error.code, 'ESRCH'); return; }
    await sleep(25);
  }
  process.kill(pid, 'SIGKILL'); assert.fail('上传子进程在中断后残留');
});
