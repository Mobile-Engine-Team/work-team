import { realpathSync } from "node:fs";
import { basename, dirname, join as joinPath } from "node:path";

import type { SessionInfoReadModel } from "./session-read-model.js";
import {
  directoryWithin,
  type DirectoryWithinOptions,
} from "@openwork/mobilework-paths/directory-identity";

/**
 * Pure helpers for the default (scratch) workspace's per-session-subdir model.
 *
 * Because each default-workspace session lives in its own subdirectory (its own
 * OpenCode project), the server must (a) route per-session opencode proxy calls
 * to the right subdir and (b) aggregate the session list across subdirs. These
 * are the pure decision pieces; the I/O wiring lives in server.ts.
 */

export type OpencodeSessionRequest =
  | { kind: "create" }
  | { kind: "list" }
  | { kind: "session"; sessionId: string }
  | { kind: "other" };

/**
 * Classify an opencode proxy request (path already stripped of the `/opencode`
 * mount prefix) so the proxy can decide which directory to bind:
 * - `create`  → POST /session (allocate a new subdir)
 * - `list`    → GET /session (handled by aggregation, not single-dir binding)
 * - `session` → /session/:id/... (bind the session's subdir)
 * - `other`   → everything else (workspace root)
 */
export function classifyOpencodeSessionRequest(method: string, path: string): OpencodeSessionRequest {
  const clean = path.split("?")[0].replace(/\/+$/, "") || "/";
  const upper = method.toUpperCase();

  if (clean === "/session") {
    return upper === "POST" ? { kind: "create" } : { kind: "list" };
  }
  const match = clean.match(/^\/(?:sandbox\/)?session\/([^/]+)/);
  if (match) {
    return { kind: "session", sessionId: decodeURIComponent(match[1]) };
  }
  return { kind: "other" };
}

/**
 * Force the `directory` query parameter of an opencode request to `directory`,
 * returning a leading-`?` search string (or `""` when empty).
 *
 * The opencode SDK transmits the per-call `directory` for `session.create` (and
 * friends) as a `?directory=` query param — NOT the `x-opencode-directory`
 * header (the header is only rewritten to a query for GET/HEAD). The app always
 * sends the workspace root there, so to land a default-workspace session in its
 * own subdir the proxy must overwrite this query param, not just the header.
 */
export function overrideDirectoryQueryParam(search: string, directory: string): string {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  // Keep every other param byte-for-byte (they are already SDK-encoded; round-
  // tripping through URLSearchParams would turn `%20` into `+`). Match the SDK's
  // own encoding (`encodeURIComponent`) for the value we inject.
  const kept = raw.split("&").filter((segment) => segment !== "" && !segment.startsWith("directory="));
  kept.push(`directory=${encodeURIComponent(directory)}`);
  return `?${kept.join("&")}`;
}

/**
 * 请求 query 是否已带 `directory=`（与 overrideDirectoryQueryParam 同一段解析口径）。
 * 用于「缺席才注入」（P1-8/F3）：渲染层已定向会话子目录的 GET（permission/question
 * 列表等）不得被覆写回工作区根。
 */
export function hasDirectoryQueryParam(search: string): boolean {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  return raw.split("&").some((segment) => segment.startsWith("directory="));
}

/**
 * Whether an opencode proxy request (path already stripped of the `/opencode`
 * mount prefix) is the live SSE event stream `GET /event`.
 *
 * For the default workspace this stream must be re-sourced from the aggregated
 * `/global/event` endpoint: opencode's `/event` is directory-scoped (it filters
 * to `location.directory === <connection directory>`), so a root-bound `/event`
 * never sees events from the per-session subdirs. See {@link transformGlobalEventFrame}.
 */
export function isOpencodeEventStreamRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== "GET") return false;
  const clean = path.split("?")[0].replace(/\/+$/, "") || "/";
  return clean === "/event";
}

/**
 * Server-facing alias of the shared {@link DirectoryWithinOptions}
 * (`@openwork/mobilework-paths/directory-identity`): 目录归一口径只有一份实现，
 * 这里只保留 server 侧的选项名（含流式调用方的 `onMismatch` / 归属过滤告警）。
 */
export type DirectoryWithinWorkspaceOptions = DirectoryWithinOptions & {
  /**
   * 归属过滤（最长前缀归属，见 workspace-ownership.ts）：「子树内」只是必要
   * 条件——默认根内允许建嵌套子工作区，其目录同样在父工作区子树内，但事件
   * 归子工作区。返回 false 时该目录的帧被丢弃（onOwnedElsewhere 告警）。
   */
  ownerFilter?: (directory: string) => boolean;
  /** 目录在子树内但归属其他（嵌套）工作区时的告警，去重约定同 onMismatch。 */
  onOwnedElsewhere?: (directory: string) => void;
  /** 本工作区保留下来的事件。用于在会话空闲后收起空的任务目录，不改帧内容。 */
  onKept?: (directory: string, payload: unknown) => void;
}

/**
 * Best-effort {@link realpathSync}: resolve symlinks, and when the path itself
 * does not exist (e.g. a since-deleted session subdir) resolve the deepest
 * existing ancestor and re-append the missing tail unchanged. The ancestor
 * walk matters: resolving one side while falling back to the raw other side
 * would re-break the comparison exactly where realpath was needed (macOS
 * `/var` → `/private/var`: root resolves, missing subdir doesn't).
 *
 * Sync by design — the SSE frame transform chain (`createGlobalEventSseTransform`
 * → `transformGlobalEventFrame` → `directoryWithinWorkspace`) is synchronous,
 * and an async realpath would force the whole per-frame pipeline async for a
 * rare symlink case; the stream caller caches results per unique directory, so
 * the syscall cost is bounded.
 */
export function realpathBestEffort(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const tail: string[] = [];
    let cursor = path;
    for (;;) {
      const parent = dirname(cursor);
      if (parent === cursor) return path; // 走到文件系统根仍全部失败——放弃归一
      tail.unshift(basename(cursor));
      cursor = parent;
      try {
        return joinPath(realpathSync(cursor), ...tail);
      } catch {
        // 继续向上找现存祖先
      }
    }
  }
}

/**
 * Whether `directory` is the workspace root or a descendant of it. Used to
 * filter the aggregated `/global/event` stream (which carries every directory
 * on the host) down to the current default workspace's subtree — both keeping
 * subdir-session events and excluding other workspaces' events.
 *
 * `sep` is the platform path separator (callers pass node's `path.sep`); a
 * prefix match guards against sibling dirs that merely share a string prefix
 * (e.g. `/ws/root-other` must not match `/ws/root`).
 */
export function directoryWithinWorkspace(
  directory: string | null | undefined,
  workspaceRoot: string,
  sep: string,
  options?: DirectoryWithinWorkspaceOptions,
): boolean {
  return directoryWithin(directory, workspaceRoot, sep, options);
}

/**
 * Split an accumulating SSE buffer into complete frames (separated by a blank
 * line) and the trailing partial frame. The partial `rest` must be carried over
 * to the next chunk before splitting again.
 */
export function splitSseFrames(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  return { frames: parts, rest };
}

/**
 * Transform one SSE frame from opencode's `/global/event` (whose `data:` is a
 * `{ directory, payload }` GlobalEvent) into a plain `/event` frame (whose
 * `data:` is the unwrapped `payload`), so the existing client event parser needs
 * no changes:
 * - in-workspace directory → re-emit the frame with `data:` set to `payload`,
 *   preserving any `event:` / `id:` lines;
 * - out-of-workspace directory → `null` (drop the frame);
 * - heartbeat/comment frames, non-GlobalEvent data, or unparseable data →
 *   passed through unchanged (defensive: never choke the stream).
 */
export function transformGlobalEventFrame(
  frame: string,
  workspaceRoot: string,
  sep: string,
  withinOptions?: DirectoryWithinWorkspaceOptions,
): string | null {
  const lines = frame.split(/\r?\n/);
  const dataParts: string[] = [];
  const otherLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataParts.push(line.slice("data:".length).replace(/^ /, ""));
    } else {
      otherLines.push(line);
    }
  }
  if (dataParts.length === 0) return frame;

  let parsed: unknown;
  try {
    parsed = JSON.parse(dataParts.join("\n"));
  } catch {
    return frame;
  }
  if (!parsed || typeof parsed !== "object") return frame;

  const record = parsed as { directory?: unknown; payload?: unknown };
  if (typeof record.directory !== "string" || !("payload" in record)) return frame;

  // 账号级目录通知归属整个引擎；会话事件仍按真实目录和最长前缀归属隔离。
  const globalCatalogEvent = record.directory === "global"
    && record.payload !== null && typeof record.payload === "object"
    && "type" in record.payload
    && (record.payload.type === "provider.changed" || record.payload.type === "skill.updated");
  if (!globalCatalogEvent) {
    if (!directoryWithinWorkspace(record.directory, workspaceRoot, sep, withinOptions)) return null;
    if (withinOptions?.ownerFilter && !withinOptions.ownerFilter(record.directory)) {
      withinOptions.onOwnedElsewhere?.(record.directory);
      return null;
    }
  }

  withinOptions?.onKept?.(record.directory, record.payload);
  const kept = otherLines.filter((line) => line !== "");
  kept.push(`data: ${JSON.stringify(record.payload)}`);
  return kept.join("\n");
}

/**
 * A streaming transform that turns opencode's `/global/event` SSE body into the
 * directory-scoped `/event` body the client expects: it re-buffers across chunk
 * boundaries, splits into frames, and applies {@link transformGlobalEventFrame}
 * to each, dropping frames for directories outside this workspace.
 *
 * Stream-level wrappers around {@link DirectoryWithinWorkspaceOptions}:
 * `realpath` results are cached per unique path (one syscall per directory per
 * stream, not per frame), and `onMismatch` fires at most once per unique
 * foreign directory per stream — a shared host legitimately carries other
 * workspaces' events, so per-frame warns would spam the log.
 */
export function createGlobalEventSseTransform(
  workspaceRoot: string,
  sep: string,
  withinOptions?: DirectoryWithinWorkspaceOptions,
): TransformStream<string, string> {
  let buffer = "";
  let options = withinOptions;
  if (options) {
    const realpathCache = new Map<string, string>();
    const realpath = options.realpath;
    const onMismatch = options.onMismatch;
    const onOwnedElsewhere = options.onOwnedElsewhere;
    const onKept = options.onKept;
    const warned = new Set<string>();
    options = {
      caseSensitive: options.caseSensitive,
      ownerFilter: options.ownerFilter,
      onKept,
      realpath: realpath
        ? (path) => {
            const cached = realpathCache.get(path);
            if (cached !== undefined) return cached;
            const resolved = realpath(path);
            realpathCache.set(path, resolved);
            return resolved;
          }
        : undefined,
      onMismatch: onMismatch
        ? (directory) => {
            if (warned.has(directory)) return;
            warned.add(directory);
            onMismatch(directory);
          }
        : undefined,
      onOwnedElsewhere: onOwnedElsewhere
        ? (directory) => {
            if (warned.has(directory)) return;
            warned.add(directory);
            onOwnedElsewhere(directory);
          }
        : undefined,
    };
  }
  const emit = (controller: TransformStreamDefaultController<string>, frame: string) => {
    const out = transformGlobalEventFrame(frame, workspaceRoot, sep, options);
    if (out !== null) controller.enqueue(`${out}\n\n`);
  };
  return new TransformStream<string, string>({
    transform(chunk, controller) {
      buffer += chunk;
      const { frames, rest } = splitSseFrames(buffer);
      buffer = rest;
      for (const frame of frames) emit(controller, frame);
    },
    flush(controller) {
      if (!buffer) return;
      emit(controller, buffer);
      buffer = "";
    },
  });
}

function sessionSortKey(session: SessionInfoReadModel): number {
  return session.time?.updated ?? session.time?.created ?? 0;
}

/**
 * Merge session lists from several subdir projects into one list sorted by
 * recency (newest first), de-duplicated by id (newest wins), then paginated.
 * Per-project pagination would be wrong across projects, so callers fetch full
 * lists per subdir and paginate the merged result here.
 */
export function mergeSessionLists(
  lists: SessionInfoReadModel[][],
  options: { start?: number; limit?: number } = {},
): SessionInfoReadModel[] {
  const byId = new Map<string, SessionInfoReadModel>();
  for (const list of lists) {
    for (const session of list) {
      const existing = byId.get(session.id);
      if (!existing || sessionSortKey(session) > sessionSortKey(existing)) {
        byId.set(session.id, session);
      }
    }
  }

  const sorted = [...byId.values()].sort((a, b) => sessionSortKey(b) - sessionSortKey(a));

  const start = Math.max(0, options.start ?? 0);
  const end = options.limit != null ? start + Math.max(0, options.limit) : undefined;
  return sorted.slice(start, end);
}
