import { canonicalResultFileInput, normalizeResultFilePaths } from "./result-file-contract.js";
import { engineFileWriteInputPath, engineFileWriteToolKind } from "./engine-file-write-tools.js";
import {
  diffResultFileSnapshots,
  isResultFilePath,
  type ResultFileSnapshot,
} from "./result-file-snapshot.js";
import type { ResultFileDeliveryMode } from "../result-file-delivery-mode.js";

export type ResultFileMessage = {
  info: {
    id: string;
    role: string;
  };
  parts: unknown[];
};

export type ResultFileRound = {
  userMessageId: string;
  lastAssistantMessageId: string;
  messages: ResultFileMessage[];
};

export type PersistedResultFilePart = {
  id: string;
  sessionID: string;
  messageID: string;
  type: "tool";
  callID: string;
  tool: "result_file";
  state: {
    status: "completed";
    input: {
      output_paths: string[];
      label: string;
    };
    output: string;
    title: string;
    metadata: {
      mobileworkFinalizer: true;
      roundUserMessageID: string;
      resultFileDeliveryMode: ResultFileDeliveryMode;
    };
    time: {
      start: number;
      end: number;
    };
  };
};

type Registration = {
  ok: boolean;
  deliveryMode: ResultFileDeliveryMode;
  delivered: string[];
  outputPaths: string[];
  skipped: Array<{ path: string; reason: string }>;
  label?: string;
  title?: string;
};

type RoundState = {
  userMessageId: string;
  before: ResultFileSnapshot;
};

type ResultFileFinalizerOptions = {
  worktree: string;
  captureSnapshot: () => Promise<ResultFileSnapshot>;
  loadMessages: (sessionId: string) => Promise<ResultFileMessage[]>;
  registerFiles: (input: {
    worktree: string;
    sessionId: string;
    outputPaths: string[];
    label: string;
  }) => Promise<Registration>;
  persistPart: (input: {
    sessionId: string;
    messageId: string;
    partId: string;
    part: PersistedResultFilePart;
  }) => Promise<void>;
  warn: (message: string, error?: unknown) => void;
};

export type ResultFileFinalizer = {
  startRound: (sessionId: string, userMessageId: string) => Promise<void>;
  finishRound: (sessionId: string) => Promise<void>;
};

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}
function toolState(part: unknown): unknown {
  return objectField(part, "state");
}

function isResultFileToolPart(part: unknown): boolean {
  return objectField(part, "type") === "tool" && objectField(part, "tool") === "result_file";
}

function resultFilePartInput(part: unknown): unknown {
  return objectField(toolState(part), "input");
}

function resultFilePartMetadata(part: unknown): unknown {
  return objectField(toolState(part), "metadata") ?? objectField(part, "metadata");
}

// 工作区外路径不能靠正文/命令输出正则授权。这里只采信引擎记录为 completed 的
// 文件写入工具及其结构化路径字段；registerResultFiles 随后还会 stat 精确路径。
// write/edit 族 input 直接带路径；patch 族（apply_patch/patch）路径在
// metadata.files[]，无单文件路径字段，不在本收集范围。
function completedTrustedWritePath(part: unknown): string | null {
  const kind = engineFileWriteToolKind(objectField(part, "tool"));
  if (kind !== "write" && kind !== "edit") return null;
  const state = toolState(part);
  if (objectField(state, "status") !== "completed") return null;

  const path = engineFileWriteInputPath(objectField(state, "input"));
  if (path && isResultFilePath(path)) return path;

  const fileDiff = objectField(objectField(state, "metadata"), "filediff");
  const file = objectField(fileDiff, "file");
  if (typeof file !== "string") return null;
  const trimmed = file.trim();
  return trimmed && isResultFilePath(trimmed) ? trimmed : null;
}

function isFinalizerMetadata(metadata: unknown, userMessageId: string): boolean {
  return objectField(metadata, "mobileworkFinalizer") === true
    && objectField(metadata, "roundUserMessageID") === userMessageId;
}

export function currentResultFileRound(
  messages: ResultFileMessage[],
): ResultFileRound | null {
  let userIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.info.role === "user") {
      userIndex = index;
      break;
    }
  }
  if (userIndex < 0) return null;

  const roundMessages = messages.slice(userIndex);
  const userMessage = roundMessages[0];
  if (!userMessage) return null;

  let lastAssistantMessageId = "";
  for (const message of roundMessages) {
    if (message.info.role === "assistant") lastAssistantMessageId = message.info.id;
  }
  if (!lastAssistantMessageId) return null;

  return {
    userMessageId: userMessage.info.id,
    lastAssistantMessageId,
    messages: roundMessages,
  };
}

export function collectRoundResultFilePaths(round: ResultFileRound): string[] {
  const paths: string[] = [];
  for (const message of round.messages) {
    for (const part of message.parts) {
      if (isResultFileToolPart(part)) {
        paths.push(...normalizeResultFilePaths(resultFilePartInput(part)));
        continue;
      }
      const writtenPath = completedTrustedWritePath(part);
      if (writtenPath) paths.push(writtenPath);
    }
  }
  return Array.from(new Set(paths));
}

export function hasPersistedResultFileFinalizer(round: ResultFileRound): boolean {
  return round.messages.some((message) =>
    message.parts.some((part) =>
      isResultFileToolPart(part)
      && isFinalizerMetadata(resultFilePartMetadata(part), round.userMessageId)
    )
  );
}

function stableRoundSuffix(sessionId: string, userMessageId: string): string {
  return `${sessionId}_${userMessageId}`
    .replace(/[^a-zA-Z0-9_.-]+/g, "-")
    .slice(-96);
}

function createPersistedPart(input: {
  sessionId: string;
  messageId: string;
  userMessageId: string;
  outputPaths: string[];
  output: string;
  deliveryMode: ResultFileDeliveryMode;
  now: number;
}): PersistedResultFilePart {
  const suffix = stableRoundSuffix(input.sessionId, input.userMessageId);
  return {
    id: `prt_mobilework_result_${suffix}`,
    sessionID: input.sessionId,
    messageID: input.messageId,
    type: "tool",
    callID: `call_mobilework_result_${suffix}`,
    tool: "result_file",
    state: {
      status: "completed",
      input: canonicalResultFileInput(input.outputPaths),
      output: input.output,
      title: "本轮交付文件",
      metadata: {
        mobileworkFinalizer: true,
        roundUserMessageID: input.userMessageId,
        resultFileDeliveryMode: input.deliveryMode,
      },
      time: {
        start: input.now,
        end: input.now,
      },
    },
  };
}

export function createResultFileFinalizer(
  options: ResultFileFinalizerOptions,
): ResultFileFinalizer {
  const rounds = new Map<string, RoundState>();
  const inFlight = new Map<string, Promise<void>>();
  const completed = new Set<string>();

  const startRound = async (sessionId: string, userMessageId: string): Promise<void> => {
    const before = await options.captureSnapshot();
    rounds.set(sessionId, { userMessageId, before });
  };

  const finalize = async (sessionId: string): Promise<void> => {
    try {
      const messages = await options.loadMessages(sessionId);
      const round = currentResultFileRound(messages);
      if (!round) return;

      const completionKey = `${sessionId}:${round.userMessageId}`;
      if (completed.has(completionKey) || hasPersistedResultFileFinalizer(round)) {
        completed.add(completionKey);
        return;
      }

      const state = rounds.get(sessionId);
      const activePaths = collectRoundResultFilePaths(round);
      const after = await options.captureSnapshot();
      const changedPaths = state && state.userMessageId === round.userMessageId
        ? diffResultFileSnapshots(state.before, after)
        : [];
      const outputPaths = Array.from(new Set([...activePaths, ...changedPaths]));
      if (outputPaths.length === 0) return;

      const registration = await options.registerFiles({
        worktree: options.worktree,
        sessionId,
        outputPaths,
        label: "本轮交付文件",
      });
      const skipped = new Set(registration.skipped.map((item) => item.path));
      const successfulPaths = registration.outputPaths.filter((path) => !skipped.has(path));
      if (successfulPaths.length === 0) return;

      const now = Date.now();
      const part = createPersistedPart({
        sessionId,
        messageId: round.lastAssistantMessageId,
        userMessageId: round.userMessageId,
        outputPaths: successfulPaths,
        output: JSON.stringify(registration, null, 2),
        deliveryMode: registration.deliveryMode,
        now,
      });
      await options.persistPart({
        sessionId,
        messageId: round.lastAssistantMessageId,
        partId: part.id,
        part,
      });
      completed.add(completionKey);
    } catch (error) {
      options.warn(`[result-file-finalizer] 结束兜底失败：${sessionId}`, error);
    }
  };

  const finishRound = (sessionId: string): Promise<void> => {
    const existing = inFlight.get(sessionId);
    if (existing) return existing;

    const task = finalize(sessionId).finally(() => {
      inFlight.delete(sessionId);
    });
    inFlight.set(sessionId, task);
    return task;
  };

  return { startRound, finishRound };
}
