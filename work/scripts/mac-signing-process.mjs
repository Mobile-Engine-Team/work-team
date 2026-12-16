import { fork } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export function runPackageWorker(job, { signal, onEvent, logFile, workerUrl = new URL('./mac-signing-worker.mjs', import.meta.url) }) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = fork(workerUrl, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: [] });
    let failure, lastStatus;
    const abort = () => { if (child.connected) child.send({ type: 'abort' }, error => { if (error) failure ??= error; }); };
    signal?.addEventListener('abort', abort, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', text => {
        if (failure) return;
        try { appendFileSync(logFile, `[${job.index + 1}] ${text}`); }
        catch (error) { failure = error; abort(); }
      });
    }
    child.on('message', event => {
      if (event.type === 'error') failure = new Error(event.message);
      else {
        if (event.type === 'record') lastStatus = event.value.status;
        try { onEvent(event); }
        catch (error) { failure ??= error; abort(); }
      }
    });
    child.once('error', error => { failure = error; });
    // close 晚于退出和日志管道关闭；父进程必须等这里再清理所有任务共用的钥匙串。
    child.once('close', code => {
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (code !== 0 || !['complete', 'inspected'].includes(lastStatus)) reject(new Error(`签名任务提前退出（${code}，${lastStatus ?? '未开始'}）`));
      else resolve();
    });
    child.send({ type: 'start', job }, error => { if (error) failure ??= error; });
  });
}
