import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse, type ParseError } from "jsonc-parser";
import type { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { ApiError } from "./errors.js";
import { engineDirectoryKey } from "./on-disk-directory.js";
import { normalizeOpencodeDirectory } from "./opencode-touched-directories.js";

type Client = ReturnType<typeof createOpencodeClient>;
type DirectoryState = { tail: Promise<void>; revision?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Effective config may contain inherited defaults. Every projected value must
// still match; unrelated directory configuration is intentionally left alone.
function containsProjection(actual: unknown, expected: unknown): boolean {
  if (isRecord(expected)) {
    return isRecord(actual) && Object.entries(expected)
      .every(([key, value]) => containsProjection(actual[key], value));
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length
      && expected.every((value, index) => containsProjection(actual[index], value));
  }
  return actual === expected;
}

/** Internal runs own a directory for their entire lifetime, including event-stream
 * completion. Read the authoritative projection at admission, never on a timer.
 * The revision is an applied-config watermark, not another model catalog.
 */
export class OpencodeDirectoryRuns {
  private readonly directories = new Map<string, DirectoryState>();

  async run<T>(input: {
    baseUrl: string;
    directory: string;
    providersPath?: string;
    client: Client;
    execute: () => Promise<T>;
  }): Promise<T> {
    if (!input.providersPath) return input.execute();
    // 两类事实分开（2026-09-18 修正）：**发给引擎的目录**必须是传输拼写（Windows 上要剥掉
    // `\\?\` 扩展前缀，见 normalizeOpencodeDirectory —— 否则引擎按扩展长度路径过滤会返回空会话），
    // **排队键**才用目录身份（同一物理目录的不同拼写共用一条队列，否则会并发跑进同一目录）。
    const directory = normalizeOpencodeDirectory(input.directory);
    const queueKey = engineDirectoryKey(input.directory);
    const key = JSON.stringify([input.baseUrl.replace(/\/+$/, ""), queueKey]);
    let state = this.directories.get(key);
    if (!state) {
      state = { tail: Promise.resolve() };
      this.directories.set(key, state);
    }
    const previous = state.tail;
    let release = () => {};
    state.tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const content = await readFile(input.providersPath, "utf8");
      const errors: ParseError[] = [];
      const projection: unknown = parse(content, errors, { allowTrailingComma: true });
      if (errors.length || !isRecord(projection)) {
        throw new ApiError(500, "opencode_config_invalid", "模型配置文件格式错误");
      }
      const revision = createHash("sha256").update(content).digest("hex");
      let needsReload = state.revision !== undefined && state.revision !== revision;
      if (state.revision === undefined) {
        const effective = await input.client.config.get({ directory });
        if (effective.error || !effective.data) {
          throw new ApiError(502, "opencode_config_unavailable", "无法读取运行配置");
        }
        // A pre-existing instance may have been warmed by a status/list request.
        // Cold instances load current config here and must not be disposed.
        needsReload = !containsProjection(effective.data, projection);
      }
      if (needsReload) {
        const [status, permissions, questions] = await Promise.all([
          input.client.session.status({ directory }),
          input.client.permission.list({ directory }),
          input.client.question.list({ directory }),
        ]);
        if (status.error || permissions.error || questions.error
          || !status.data || !permissions.data || !questions.data) {
          throw new ApiError(502, "opencode_activity_unavailable", "无法确认运行状态，配置尚未更新");
        }
        // Non-idle includes retry; permission/question waits must also prevent
        // disposal, even when the engine reports the session as idle.
        if (Object.values(status.data).some((item) => item.type !== "idle")
          || permissions.data.length || questions.data.length) {
          throw new ApiError(409, "opencode_directory_busy", "该目录仍有任务运行或等待确认，请结束后再运行");
        }
        const disposed = await input.client.instance.dispose({ directory });
        if (disposed.error || disposed.data !== true) {
          throw new ApiError(502, "opencode_reload_failed", "运行配置更新失败，请稍后重试");
        }
      }
      state.revision = revision;
      return await input.execute();
    } finally {
      release();
    }
  }
}

export const opencodeDirectoryRuns = new OpencodeDirectoryRuns();
