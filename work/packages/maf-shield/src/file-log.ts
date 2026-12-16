// MAF 送检日志的文件落盘（opencode 插件侧）。
//
// 为什么不用同步 appendFileSync：输出面的流式送检在一段回答里会打出几十上百次
// moderate，同步写盘每次都阻塞事件循环，送检本身又在模型 I/O 的关键路径上——
// 日志绝不能反过来拖垮被观测的链路。这里用「内存队列 + 定时/定量批量 flush」：
//   - log() 只做一次数组 push，零 fs 调用，O(1) 返回；
//   - flush 由 1s 定时器（unref，不挡进程退出）或队列满 64KB 触发，一次 appendFile
//     写整批，写操作串行链（chain）保证顺序、绝不并发写同一文件；
//   - 队列上限 4MB：MAF 不可用时错误日志可能随重试洪水式增长，超限直接丢弃并计数，
//     下一批补一行 dropped 标记——宁可丢日志，不能让日志把内存撑爆；
//   - 单文件 8MB 轮转 .old.log（与桌面端 file-log.mjs 的口径一致）。
//
// 全部 fs 错误静默吞掉：日志永远不能向被观测代码路径抛错。
//
// 本模块用 node:fs，**不从 index.ts 导出**——渲染层也 import 本包，导出会把 node:fs
// 拖进浏览器 bundle。插件按相对路径直接 import（同 model-policy-fs / identity-fs）。

import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";

export interface MafFileLogOptions {
  /** 日志目录绝对路径；空串 = 关闭落盘（createMafFileLog 返回 null）。 */
  dir: string;
  /** 文件名，默认 maf-engine.log（桌面主进程桥写 maf.log，两侧分开避免双进程写同一文件）。 */
  fileName?: string;
  /** 单文件上限，超出轮转为 .old.log。默认 8MB。 */
  maxFileBytes?: number;
  /** 定时 flush 间隔。默认 1000ms。 */
  flushIntervalMs?: number;
  /** 队列字节数达到该值立即 flush。默认 64KB。 */
  flushBytes?: number;
  /** 队列字节上限，超出丢弃新日志并计数。默认 4MB。 */
  maxQueueBytes?: number;
  now?: () => Date;
}

export interface MafFileLog {
  readonly filePath: string;
  info(message: string): void;
  error(message: string): void;
  /** 立即 flush 队列（测试与进程退出前用）。 */
  flush(): Promise<void>;
  /** 停掉定时器并做最后一次 flush。 */
  dispose(): Promise<void>;
}

export function createMafFileLog(options: MafFileLogOptions): MafFileLog | null {
  const dir = options.dir.trim();
  if (dir.length === 0) return null;

  const fileName = options.fileName ?? "maf-engine.log";
  const maxFileBytes = options.maxFileBytes ?? 8 * 1024 * 1024;
  const flushIntervalMs = options.flushIntervalMs ?? 1_000;
  const flushBytes = options.flushBytes ?? 64 * 1024;
  const maxQueueBytes = options.maxQueueBytes ?? 4 * 1024 * 1024;
  const now = options.now ?? (() => new Date());

  const filePath = path.join(dir, fileName);
  let queue: string[] = [];
  let queuedBytes = 0;
  let dropped = 0;
  // 文件当前字节数的内存账本，避免每批都 stat；读不到按 0 起算。
  let fileBytes: number | null = null;
  // 写操作串行链：任何时刻最多一个 fs 批操作在飞，保证顺序。
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;

  const timer = setInterval(() => {
    scheduleFlush();
  }, flushIntervalMs);
  // 定时器不能撑住进程：插件跑在引擎进程里，引擎要能被桌面端随时停掉。
  timer.unref?.();

  function enqueue(line: string): void {
    if (disposed) return;
    const bytes = Buffer.byteLength(line);
    if (queuedBytes + bytes > maxQueueBytes) {
      dropped += 1;
      return;
    }
    queue.push(line);
    queuedBytes += bytes;
    if (queuedBytes >= flushBytes) scheduleFlush();
  }

  function formatLine(level: string, message: string): string {
    // 单行一条：message 内的换行压成空格，保证日志可逐行 grep。
    return `${now().toISOString()} [${level}] ${message.replace(/[\r\n]+/g, " ")}\n`;
  }

  function scheduleFlush(): void {
    if (queue.length === 0 && dropped === 0) return;
    const batch = queue;
    queue = [];
    queuedBytes = 0;
    const droppedInBatch = dropped;
    dropped = 0;
    chain = chain.then(() => writeBatch(batch, droppedInBatch)).catch(() => {
      // writeBatch 内部已吞错，这里只是兜底，绝不让 chain 变成 rejected 死链。
    });
  }

  async function writeBatch(batch: string[], droppedInBatch: number): Promise<void> {
    try {
      let text = batch.join("");
      if (droppedInBatch > 0) {
        text += formatLine("ERROR", `maf log queue overflow, dropped ${droppedInBatch} line(s)`);
      }
      const bytes = Buffer.byteLength(text);
      if (fileBytes === null) {
        fileBytes = await stat(filePath)
          .then((s) => s.size)
          .catch(() => 0);
      }
      if (fileBytes + bytes > maxFileBytes) {
        await rename(filePath, filePath.replace(/\.log$/, ".old.log")).catch(() => {
          // 文件不存在或被占用：放弃本次轮转，继续追加。
        });
        fileBytes = 0;
      }
      await appendFile(filePath, text, "utf8");
      fileBytes += bytes;
    } catch {
      // 目录不可写等：日志通道静默失效，绝不影响送检链路。
    }
  }

  // 目录在首次创建 logger 时就绪一次；失败则由 writeBatch 的 catch 兜住。
  void mkdir(dir, { recursive: true }).catch(() => {});

  return {
    filePath,
    info(message) {
      enqueue(formatLine("INFO", message));
    },
    error(message) {
      enqueue(formatLine("ERROR", message));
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
