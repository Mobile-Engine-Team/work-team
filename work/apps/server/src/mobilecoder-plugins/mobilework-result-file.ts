import { isAbsolute, join, parse } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { z } from "zod";

import { resolveTimestampChildDir } from "../session-subdir-map.js";
import {
  resolveResultFileDeliveryMode,
  type ResultFileDeliveryMode,
} from "../result-file-delivery-mode.js";
import {
  normalizeResultFilePaths,
  resultFileTextField,
} from "./result-file-contract.js";
import {
  createResultFileFinalizer,
  type PersistedResultFilePart,
  type ResultFileMessage,
} from "./result-file-finalizer.js";
import { registerResultFiles } from "./result-file-register.js";
import { captureResultFileSnapshot } from "./result-file-snapshot.js";

/**
 * MobileWork `result_file` tool — the explicit deliverable channel for issue #187.
 *
 * The agent calls this AFTER producing the user-facing final files (reports,
 * exports, etc.) to register them as deliverables. Desktop-managed engines use
 * `source` mode: the successful source path is persisted and no duplicate is
 * created. Standalone/remote engines use `outbox` mode: each file is copied to
 * `.mobilework/outbox/<sessionId>/` so a client that cannot access the engine's
 * filesystem still has a server-readable delivery endpoint.
 *
 * This is the explicit/intent-driven path. At session idle the finalizer also
 * merges completed write/edit tool metadata and workspace snapshot changes, so
 * a missed explicit call does not hide files that the engine demonstrably wrote.
 * Arbitrary prose, bash/stdout, and MCP output are never path-authority inputs.
 *
 * The plugin runs in the engine process with node fs access; it copies directly
 * into the workspace — no server write endpoint needed. The outbox root is the
 * session's working directory (`context.directory` — the model CWD, matching the
 * inbox convention in `resolveSessionInbox`); per-session scoping inside the
 * outbox uses `context.sessionID`. `context.worktree` is only a fallback: it is
 * git-derived (`/` for non-git session dirs, the repo root for workspaces nested
 * inside a repo) and can diverge from the workspace root the server lists from.
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（引擎 legacy 加载器把
 * 命名空间里的每个 export 都当插件入口调用）；`registerResultFiles` 等实现放
 * result-file-register.ts。契约由 plugin-entry-exports.test.ts 守护。
 */

type OpenCodeContext = {
  agent?: string;
  sessionID?: string;
  messageID?: string;
  directory?: string;
  worktree?: string;
};

/**
 * opencode maps any session directory that is NOT inside a git repo to the
 * "global" project and reports `worktree: "/"`. Treating that as the workspace
 * root turns the outbox into `/.mobilework/outbox` (EROFS on macOS, EPERM on
 * Linux) and makes the finalizer snapshot scan the whole filesystem. Reject the
 * filesystem root (and non-absolute values) so callers fall back to the next
 * candidate (`context.directory`, the real session/workspace directory).
 */
function sanitizeWorktree(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || !isAbsolute(trimmed)) return "";
  return trimmed === parse(trimmed).root ? "" : trimmed;
}

/**
 * 出件箱根目录解析：优先 `directory`（会话 CWD —— 与 inbox、/files/raw 的
 * 会话子目录约定同源），`worktree` 兜底。worktree 是 git 派生的（非 git 目录
 * 为 "/"，嵌套在仓库里的工作区则是仓库根），可能偏离 server 侧 listing 读取的
 * 工作区根，不能再作为首选。
 */
function resolveOutboxRoot(
  directory: string | undefined,
  worktree: string | undefined,
): string {
  return sanitizeWorktree(directory) || sanitizeWorktree(worktree);
}

/**
 * outbox 复制根。新会话的引擎 CWD **就是**任务产物时间目录（server 在
 * session.create 时分配，三类 local 工作区统一 `<root>/<ts>/`），
 * 扫描 CWD 子级无命中 → 复制根即 CWD，产物落进 `<ts>/.mobilework/outbox/`。
 * 子级命中分支只服务历史形态会话（随机 dirId 或复合 `<dirId>/<ts>` 映射、CWD
 * 停在容器层）：把复制目标重定向进 `<CWD>/<ts>/`。
 *
 * 只重定向 outbox 模式的复制目标；source 模式的相对路径解析基准（worktree）保持
 * CWD 不变——模型把文件写在 CWD 任何位置（含时间目录内外）都能登记。命名格式的
 * 单一事实源见 session-subdir-map.ts（isTimestampDirId）。
 */
function resolveOutboxCopyRoot(
  directory: string | undefined,
  worktree: string | undefined,
): string {
  const base = resolveOutboxRoot(directory, worktree);
  if (!base) return "";
  const timestampDir = resolveTimestampChildDir(base);
  return timestampDir ? join(base, timestampDir) : base;
}

/**
 * source 模式的产物目录引导：返回 CWD 内的时间目录名或 null。新会话的 CWD 就是
 * 时间目录（无需引导，返回 null）；命中分支只服务历史形态会话（随机 dirId 或
 * 复合 `<dirId>/<ts>` 映射、CWD 停在容器层），工具描述引导模型把最终文件写进
 * 该目录。模型不遵守时产物仍落在 CWD（finalizer 快照兜底采集），是软保证。
 */
function resolveTaskArtifactDirHint(
  directory: string | undefined,
  worktree: string | undefined,
): string | null {
  const base = resolveOutboxRoot(directory, worktree);
  if (!base) return null;
  return resolveTimestampChildDir(base);
}

type OpenWorkPluginInput = {
  serverUrl?: URL;
  directory?: string;
  worktree?: string;
  deliveryMode?: ResultFileDeliveryMode;
};

type FinalizerClient = {
  session: {
    messages: (input: {
      sessionID: string;
      directory?: string;
    }) => Promise<{ data?: ResultFileMessage[]; error?: unknown }>;
  };
  part: {
    update: (input: {
      sessionID: string;
      messageID: string;
      partID: string;
      directory?: string;
      part: PersistedResultFilePart;
    }) => Promise<{ data?: unknown; error?: unknown }>;
  };
};

type OpenWorkResultFileDependencies = {
  createClient?: (input: { baseUrl: string; directory?: string }) => FinalizerClient;
  warn?: (message: string, error?: unknown) => void;
};

function sdkFinalizerClient(input: { baseUrl: string; directory?: string }): FinalizerClient {
  const client = createOpencodeClient(input);
  return {
    session: {
      messages: (parameters) => client.session.messages(parameters),
    },
    part: {
      update: (parameters) => client.part.update(parameters),
    },
  };
}

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}

function sessionIdFromEvent(input: unknown): string {
  const event = objectField(input, "event");
  if (objectField(event, "type") !== "session.idle") return "";
  const sessionID = objectField(objectField(event, "properties"), "sessionID");
  return typeof sessionID === "string" ? sessionID : "";
}

const resultFileArgsSchema = z.object({
  // NOTE: 字段名必须是 `output_paths`，与渲染端契约保持一致——卡片渲染
  // （ResultFileTool / ResultFileRow）与隐式交付物刮取（deriveOpenTargets）
  // 全部读 `output_paths`/`output_path`。曾用 `paths` 导致模型传
  // 参与前端读取字段不一致，交付物卡片拿不到路径 → 预览按钮不显示、右侧灰屏。
  output_paths: z
    .array(z.string())
    .min(1)
    .describe("要登记为交付物的文件路径列表：工作区相对路径，或可指向工作区外文件的绝对路径。"),
  label: z.string().optional().describe("交付分组标题，如「最终交付文件」。"),
  title: z.string().optional().describe("单文件标题（可选）。"),
});

export const OpenWorkResultFile = async (
  input: OpenWorkPluginInput = {},
  dependencies: OpenWorkResultFileDependencies = {},
) => {
  const deliveryMode = input.deliveryMode ?? resolveResultFileDeliveryMode();
  const worktree = resolveOutboxRoot(input.directory, input.worktree);
  // outbox 复制根与产物目录引导都在引擎 boot 时按磁盘事实解析（server 在
  // session.create 前已建好时间目录）；execute 里再按 context 重算一次，语义同源。
  const taskArtifactDir = resolveTaskArtifactDirHint(input.directory, input.worktree);
  const client = input.serverUrl && worktree
    ? (dependencies.createClient ?? sdkFinalizerClient)({
        baseUrl: input.serverUrl.toString(),
        ...(input.directory ? { directory: input.directory } : {}),
      })
    : null;
  const warn = dependencies.warn ?? ((message: string, error?: unknown) => {
    console.warn(message, error);
  });
  const finalizer = client
    ? createResultFileFinalizer({
        worktree,
        captureSnapshot: () => captureResultFileSnapshot(worktree),
        loadMessages: async (sessionId) => {
          const response = await client.session.messages({
            sessionID: sessionId,
            ...(input.directory ? { directory: input.directory } : {}),
          });
          if (response.error !== undefined) throw response.error;
          return response.data ?? [];
        },
        registerFiles: (registration) => registerResultFiles({
          ...registration,
          deliveryMode,
          // finalizer 隐式登记（write/edit 工具元数据、快照 diff）的复制目标同样
          // 落时间目录，与显式 result_file 调用一致（仅 outbox 模式生效）。
          outboxRoot: resolveOutboxCopyRoot(input.directory, input.worktree),
        }),
        persistPart: async ({ sessionId, messageId, partId, part }) => {
          const response = await client.part.update({
            sessionID: sessionId,
            messageID: messageId,
            partID: partId,
            ...(input.directory ? { directory: input.directory } : {}),
            part,
          });
          if (response.error !== undefined) throw response.error;
        },
        warn,
      })
    : null;

  return {
    tool: {
      result_file: {
        description:
          (deliveryMode === "source"
            ? "把最终成果物的源文件登记为交付物，使其出现在『本轮交付文件』卡片并可预览。"
            : "把最终成果物登记为交付物：将给定文件复制到工作区 outbox，使其出现在『本轮交付文件』卡片并可预览/下载。") +
          "完成任务、产出用户要的最终文件（报告、导出件、HTML 等）后调用它，传入这些文件的路径。" +
          (deliveryMode === "source"
            ? "支持工作区外的绝对路径（如用户指定的桌面输出目录），会保留并登记原路径；相对路径须在工作区内。"
            : "支持工作区外的绝对路径（如用户指定的桌面输出目录），会自动复制进 outbox；相对路径须在工作区内。") +
          (deliveryMode === "source" && taskArtifactDir
            ? `产出最终文件时优先写入本任务的产物目录 \`${taskArtifactDir}/\`（当前目录下，按任务创建时间命名）。`
            : "") +
          "不要登记 temp / log / cache / .lock / 中间产物。",
        args: resultFileArgsSchema.shape,
        async execute(rawArgs: unknown, context: OpenCodeContext) {
          const args = resultFileArgsSchema.parse({
            output_paths: normalizeResultFilePaths(rawArgs),
            label: resultFileTextField(rawArgs, "label"),
            title: resultFileTextField(rawArgs, "title"),
          });
          const worktree = resolveOutboxRoot(context.directory, context.worktree);
          if (!worktree) {
            throw new Error("result_file 仅在 MobileWork 引擎内可用（缺少工作区路径）。");
          }
          const registration = await registerResultFiles({
            worktree,
            outboxRoot: resolveOutboxCopyRoot(context.directory, context.worktree),
            sessionId: context.sessionID ?? "",
            outputPaths: args.output_paths,
            deliveryMode,
            ...(args.label ? { label: args.label } : {}),
            ...(args.title ? { title: args.title } : {}),
          });

          return JSON.stringify(
            {
              ok: registration.ok,
              deliveryMode: registration.deliveryMode,
              delivered: registration.delivered,
              outputPaths: registration.outputPaths,
              ...(registration.skipped.length ? { skipped: registration.skipped } : {}),
              ...(registration.label ? { label: registration.label } : {}),
              ...(registration.title ? { title: registration.title } : {}),
              note: registration.deliveryMode === "source"
                ? "已登记源文件，将显示在『本轮交付文件』卡片。"
                : "已登记到工作区 outbox，将显示在『本轮交付文件』卡片。",
            },
            null,
            2,
          );
        },
      },
    },
    "chat.message": async (
      hookInput: { sessionID?: string },
      output: { message: { id: string; role?: string } },
    ) => {
      // opencode v1.16.2 下该 hook 可能不带 sessionID 触发 —— 与 event hook 的
      // `!sessionId` 早退同款守卫,缺 sessionID 时整轮跳过,不得污染 rounds。
      const sessionID = hookInput.sessionID;
      if (!finalizer || !sessionID || (output.message.role && output.message.role !== "user")) return;
      try {
        await finalizer.startRound(sessionID, output.message.id);
      } catch (error) {
        warn(`[result-file-finalizer] 无法捕获本轮初始快照：${sessionID}`, error);
      }
    },
    event: async (eventInput: unknown) => {
      const sessionId = sessionIdFromEvent(eventInput);
      if (!sessionId) return;
      if (finalizer) await finalizer.finishRound(sessionId);
    },
  };
};
