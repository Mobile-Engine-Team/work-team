// MAF 送检日志落盘（桌面主进程侧，写 maf.log）。
//
// 与 file-log.mjs 的同步 appendFileSync 有意不同：maf:moderate 承载渲染层
// 输出面的流式送检，一段回答会打出几十上百次请求，逐条同步写盘会在主进程事件循环上
// 排队，反而拖垮被观测的链路。这里用「内存队列 + 定时/定量批量 flush」：
//   - logMaf() 只做一次数组 push，零 fs 调用；
//   - flush 由 1s 定时器（unref，不挡退出）或队列满 64KB 触发，一次 appendFile 写整批，
//     写操作串行链保证顺序、绝不并发写同一文件；
//   - 队列上限 4MB：MAF 不可用时错误日志随重试洪水增长，超限丢弃并计数，下一批补
//     一行 dropped 标记——宁可丢日志，不能让日志撑爆内存；
//   - 单文件 8MB 轮转 maf.old.log（与 file-log.mjs 口径一致）；file-log 的 janitor
//     按目录总量收口，maf.log/maf.old.log 天然被 30MB 预算覆盖。
//
// 退出语义：定时器 unref + 缓冲至多 1s，进程退出最多丢最后一批——诊断日志可以接受，
// 不为此拦 quit 流程。全部 fs 错误静默吞掉：日志永远不能向被观测路径抛错。
//
// 引擎进程（opencode 插件）侧的同构实现见 packages/maf-shield/src/file-log.ts
// （写 maf-engine.log，目录由 MAF_LOG_DIR 注入，与这里同一个 logs 目录）。

import path from "node:path";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const FLUSH_INTERVAL_MS = 1_000;
const FLUSH_BYTES = 64 * 1024;
const MAX_QUEUE_BYTES = 4 * 1024 * 1024;

export function createMafFileLog({ logDir, fileName = "maf.log", now = () => new Date() }) {
  const filePath = path.join(logDir, fileName);
  let queue = [];
  let queuedBytes = 0;
  let dropped = 0;
  let fileBytes = null;
  let chain = Promise.resolve();
  let disposed = false;

  const timer = setInterval(scheduleFlush, FLUSH_INTERVAL_MS);
  // 定时器不能撑住主进程：quit 流程不该被一条日志拖住。
  timer.unref?.();

  function formatLine(level, message) {
    return `${now().toISOString()} [${level}] ${String(message).replace(/[\r\n]+/g, " ")}\n`;
  }

  function scheduleFlush() {
    if (queue.length === 0 && dropped === 0) return;
    const batch = queue;
    queue = [];
    queuedBytes = 0;
    const droppedInBatch = dropped;
    dropped = 0;
    chain = chain.then(() => writeBatch(batch, droppedInBatch)).catch(() => {});
  }

  async function writeBatch(batch, droppedInBatch) {
    try {
      let text = batch.join("");
      if (droppedInBatch > 0) {
        text += formatLine("ERROR", `maf log queue overflow, dropped ${droppedInBatch} line(s)`);
      }
      const bytes = Buffer.byteLength(text);
      if (fileBytes === null) {
        fileBytes = await stat(filePath).then((s) => s.size).catch(() => 0);
      }
      if (fileBytes + bytes > MAX_FILE_BYTES) {
        await rename(filePath, filePath.replace(/\.log$/, ".old.log")).catch(() => {});
        fileBytes = 0;
      }
      await appendFile(filePath, text, "utf8");
      fileBytes += bytes;
    } catch {
      // 目录不可写等：日志通道静默失效，绝不影响送检链路。
    }
  }

  void mkdir(logDir, { recursive: true }).catch(() => {});

  return {
    filePath,
    log(level, message) {
      if (disposed) return;
      const line = formatLine(level, message);
      const bytes = Buffer.byteLength(line);
      if (queuedBytes + bytes > MAX_QUEUE_BYTES) {
        dropped += 1;
        return;
      }
      queue.push(line);
      queuedBytes += bytes;
      if (queuedBytes >= FLUSH_BYTES) scheduleFlush();
    },
    async flush() {
      scheduleFlush();
      await chain;
    },
    async dispose() {
      disposed = true;
      clearInterval(timer);
      scheduleFlush();
      await chain;
    },
  };
}

// 共享实例：maf.mjs（IPC 代理）等模块不持有 logger 生命周期，由 main.mjs 在
// initSharedFileLog 之后初始化——模式与 file-log.mjs 的 sharedFileLog 一致。
let sharedMafLog = null;

export function initMafFileLog(options) {
  if (!sharedMafLog) sharedMafLog = createMafFileLog(options);
  return sharedMafLog;
}

export function getMafFileLog() {
  return sharedMafLog;
}

/** 未初始化（单测、web 模式）时静默丢弃。 */
export function logMaf(level, message) {
  sharedMafLog?.log(level, message);
}
