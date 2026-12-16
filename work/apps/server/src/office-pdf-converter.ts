/**
 * Office → PDF 转换器(LibreOffice soffice headless)。
 *
 * 仅使用纯 Node API(spawn/fs),不依赖 Bun 专有 API —— openwork-server 会嵌入
 * Electron 主进程的 Node 环境运行(serve-node.ts)。soffice 二进制由桌面端解析
 * 后经 ServerConfig.officeConverterBin 注入;未配置时工厂返回 null,路由回 501。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { ensureDir, exists } from "./utils.js";

/** soffice 单次转换超时(首次冷启动可能要数十秒)。 */
const CONVERT_TIMEOUT_MS = 90_000;

export interface OfficePdfConverter {
  /** 把 absPath 指向的 Office 文档转成 PDF,返回 PDF 的绝对路径(缓存内)。 */
  convertToPdf(absPath: string): Promise<string>;
}

type CreateOfficePdfConverterOptions = {
  /** soffice 可执行文件绝对路径;为 null 时返回 null(未配置转换器)。 */
  sofficeBin: string | null;
  /** 缓存根目录(按工作区派生:`<workspace>/.mobilework/cache/pdf-preview`)。 */
  cacheRoot: string;
  publish?: <T>(operation: () => Promise<T>) => Promise<T>;
};

/**
 * 创建转换器。缓存 key 为 sha1(absPath|mtimeMs|size),源文件更新后自动失效。
 * TODO: 缓存暂无 LRU 清理,量级小,后续按需加容量上限。
 */
export function createOfficePdfConverter(options: CreateOfficePdfConverterOptions): OfficePdfConverter | null {
  const { sofficeBin, cacheRoot } = options;
  if (!sofficeBin) return null;

  // 同 key 并发请求只跑一次 soffice,其余复用同一 Promise。
  const inflight = new Map<string, Promise<string>>();

  const runConversion = async (absPath: string, cachePath: string): Promise<string> => {
    // 每次转换用独立临时目录与独立 UserInstallation profile,避免并发或常驻
    // soffice 进程的 profile 锁冲突;转完整体清理。
    const workDir = await mkdtemp(join(tmpdir(), "openwork-pdf-preview-"));
    try {
      const outDir = join(workDir, "out");
      const profileDir = join(workDir, "profile");
      await mkdir(outDir, { recursive: true });
      await runSoffice(sofficeBin, [
        "--headless",
        "--norestore",
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        "--convert-to",
        "pdf",
        "--outdir",
        outDir,
        absPath,
      ]);

      const pdfName = `${basename(absPath, extname(absPath))}.pdf`;
      const produced = join(outDir, pdfName);
      if (!(await exists(produced))) {
        throw new Error(`soffice did not produce ${pdfName}`);
      }

      // 经缓存目录内的 tmp 文件 rename 落盘,保证缓存条目原子可见。
      const publish = async () => {
        await ensureDir(cacheRoot);
        const tmpCachePath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
        await copyFile(produced, tmpCachePath);
        await rename(tmpCachePath, cachePath);
        return cachePath;
      };
      return options.publish ? await options.publish(publish) : await publish();
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };

  const convertToPdf = async (absPath: string): Promise<string> => {
    const info = await stat(absPath);
    const key = createHash("sha1").update(`${absPath}|${info.mtimeMs}|${info.size}`).digest("hex");
    const cachePath = join(cacheRoot, `${key}.pdf`);
    if (await exists(cachePath)) return cachePath;

    const pending = inflight.get(key);
    if (pending) return pending;

    const task = runConversion(absPath, cachePath).finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, task);
    return task;
  };

  return { convertToPdf };
}

function runSoffice(sofficeBin: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(sofficeBin, args, {
      env: { ...process.env },
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      // 只保留末尾一段,避免异常输出撑爆内存。
      stderr = (stderr + chunk.toString("utf8")).slice(-4096);
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`soffice conversion timed out after ${CONVERT_TIMEOUT_MS}ms`));
    }, CONVERT_TIMEOUT_MS);

    child.on("error", (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise();
        return;
      }
      rejectPromise(new Error(`soffice exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
    });
  });
}
