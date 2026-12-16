import { stripVTControlCharacters } from 'node:util';

export const signingStages = {
  queued: '排队', preparing: '解包检查', signing: '签名', runtime: '内嵌公证', app: '应用公证',
  packaging: '生成安装包', dmg: 'DMG 公证', verifying: '校验', complete: '完成', inspected: '检查完成', failed: '失败',
};
const notaryLabels = { queued: '待开始', uploading: '上传 / 校验', processing: 'Apple 处理中', stapling: '下载票据 / 校验', complete: '完成', failed: '失败', skipped: '无需提交' };
export const notaryKinds = { runtime: '内嵌程序', app: '应用', dmg: 'DMG' };
const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const done = status => ['complete', 'inspected', 'skipped'].includes(status);
const seconds = ms => `${Math.max(0, Math.round(ms / 1000))} 秒`;
const elapsed = (row, now) => row.startedAt ? seconds((row.finishedAt ? Date.parse(row.finishedAt) : now) - Date.parse(row.startedAt)) : '—';
const icon = (status, frame) => done(status) ? '✓' : status === 'failed' ? '✕' : status === 'queued' ? '·' : spinner[frame % spinner.length];

// 清除终端控制字符，按显示宽度裁剪；窄窗口不能让一行自动折回后破坏固定行布局。
export function fitLine(value, columns) {
  const clean = stripVTControlCharacters(value).replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ');
  let width = 0, result = '';
  for (const char of clean) {
    const code = char.codePointAt(0);
    const size = /\p{Mark}/u.test(char) ? 0 : code >= 0x1100 && (code <= 0x115f || code >= 0x2e80 && code <= 0xa4cf || code >= 0xac00 && code <= 0xd7af || code >= 0xf900 && code <= 0xfaff || code >= 0xfe10 && code <= 0xfe6f || code >= 0xff00 && code <= 0xff60 || code >= 0x1f300) ? 2 : 1;
    if (width + size > columns - 1) return result + '…';
    width += size; result += char;
  }
  return result;
}

export function notaryLine(row, { now = Date.now(), frame = 0 } = {}) {
  const timing = Object.entries(row.timings ?? {}).map(([key, ms]) => `${({ uploading: '上传', processing: 'Apple', stapling: '票据' })[key]} ${seconds(ms)}`).join(' / ');
  let detail = notaryLabels[row.status];
  if (row.status === 'uploading') {
    const progress = row.upload;
    if (!progress) detail += ' · 等待上传数据';
    else {
      const filled = Math.floor(progress.percent / 10);
      const mb = bytes => (bytes / 1_000_000).toFixed(1);
      const fresh = now - Date.parse(progress.updatedAt) < 15_000;
      const rate = fresh && progress.bytesPerSecond > 0 ? `约 ${mb(progress.bytesPerSecond)} MB/s` : '速度 —';
      const eta = fresh && progress.remainingSeconds !== null ? `剩余约 ${progress.remainingSeconds} 秒` : '剩余 —';
      detail = `[${'━'.repeat(filled)}${'·'.repeat(10 - filled)}] ${progress.percent.toFixed(1)}% ${mb(progress.uploadedBytes)}/${mb(progress.totalBytes)} MB ${rate} ${progress.percent === 100 ? '等待上传确认' : eta}`;
    }
  } else if (row.phaseStartedAt && !done(row.status) && row.status !== 'failed') detail += ` ${seconds(now - Date.parse(row.phaseStartedAt))}`;
  return `${icon(row.status, frame)} ${row.label}  ·  ${detail}  ·  总 ${elapsed(row, now)}${timing && row.status !== 'uploading' ? `  |  ${timing}` : ''}`;
}

export function dashboardLines(manifest, { now = Date.now(), frame = 0 } = {}) {
  const active = [...new Set(manifest.packages.filter(row => !done(row.status)).map(row => signingStages[row.status]))];
  const count = manifest.packages.filter(row => done(row.status)).length;
  const stages = ['preparing', 'signing', 'runtime', 'app', 'packaging', 'dmg', 'verifying'];
  const current = new Set(manifest.packages.map(row => row.status));
  const stageLine = keys => keys.map(key => `${manifest.status === 'complete' ? '✓' : current.has(key) ? '●' : '○'} ${signingStages[key]}`).join('  →  ');
  const lines = [
    'MobileWork  ·  macOS 签名与公证',
    `总耗时 ${elapsed(manifest, now)}   已完成 ${count}/${manifest.packages.length}   并行 ${manifest.jobs}`, '',
    stageLine(stages.slice(0, 4)), stageLine(stages.slice(4)),
    `当前：${manifest.status === 'stopping' ? '正在停止，等待任务退出并清理钥匙串' : active.join(' / ') || '全部完成'}`, '',
    '包进度',
    ...manifest.packages.map(row => `${icon(row.status, frame)} ${row.label}  ·  ${signingStages[row.status]}  ·  ${elapsed(row, now)}`), '',
    `公证进度  ${manifest.submissions.filter(row => row.status === 'complete').length}/${manifest.submissions.filter(row => row.status !== 'skipped').length}`,
    ...manifest.submissions.map(row => notaryLine(row, { now, frame })), '',
    '上传含本地预检和网络传输；Apple 为上传后的等待；票据含下载、附加、校验及重试。',
    '详细记录：signing-report.json / signing.log   ·   Ctrl+C 安全停止',
  ];
  return lines;
}

export function createDashboard(manifest, { output = process.stdout, enabled = output.isTTY && process.env.TERM !== 'dumb', now = Date.now, interval = 100 } = {}) {
  let timer, frame = 0, stopped = false;
  const seen = new Map();
  const render = () => {
    if (stopped) return;
    if (!enabled) {
      for (const row of [...manifest.packages, ...manifest.submissions]) {
        const key = row.key ?? row.source;
        if (seen.get(key) === row.status) continue;
        seen.set(key, row.status);
        output.write(`${row.label}：${signingStages[row.status] ?? notaryLabels[row.status]}（${elapsed(row, now())}）\n`);
      }
      return;
    }
    const columns = Math.max(2, (output.columns || 100) - 1);
    const height = Math.max(2, (output.rows || 30) - 1);
    let lines = dashboardLines(manifest, { now: now(), frame: frame++ });
    if (lines.length > height) lines = [...lines.slice(0, height - 1), '窗口高度不足，请调高窗口查看所有进度；详情已写入报告。'];
    const colored = lines.map((line, index) => {
      const text = fitLine(line, columns);
      const color = index === 0 ? '1;36' : line.startsWith('✓') ? '32' : line.startsWith('✕') ? '31' : line.includes('●') ? '36' : '0';
      return `\x1b[${color}m${text}\x1b[0m\x1b[K`;
    });
    output.write(`\x1b[H${colored.join('\r\n')}\x1b[J`);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true; clearInterval(timer);
    output.removeListener('resize', render); process.removeListener('exit', stop);
    if (enabled) output.write('\x1b[0m\x1b[?25h\x1b[?1049l');
  };
  if (enabled) {
    output.write('\x1b[?1049h\x1b[?25l');
    output.on('resize', render); process.once('exit', stop);
    timer = setInterval(render, interval); timer.unref();
  }
  render();
  return { update: render, stop };
}
