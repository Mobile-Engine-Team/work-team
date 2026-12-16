import type { UIMessage } from "ai";

import { SYNTHETIC_DELIVERABLES_MESSAGE_PREFIX } from "../../../../app/types";
import {
  deriveOpenTargets,
  isCollectibleArtifactTarget,
  matchFileTargetByPath,
  mergeDeliverableOpenTargets,
  type OpenTarget,
} from "./open-target";

/**
 * 「每轮交付文件」汇总卡片兼容层。
 *
 * OpenWork 的 `result_file` 内置工具要 agent **主动调用**才会在对话流里渲染出
 * 「最终交付文件」卡片，真实会话里常被漏掉。本模块改为在**渲染期**判断每轮是否
 * 结束（事件层面的 idle，而非提示词），把该轮新产出的交付物（doc/sheet/slides/
 * image/pdf/html/url）汇总成一条合成 assistant 消息，内含单个 `result_file`
 * dynamic-tool part，复用现有的 {@link ResultFileTool} 卡片渲染。
 *
 * 新后端会在每轮结束时持久化规范汇总 part，前端只负责隐藏同轮较早的主动登记。
 * 旧后端未声明该能力时，继续在渲染期派生合成消息，保证向后兼容。
 */

/** 判断一条消息是否为本模块合成的「本轮交付文件」汇总消息。 */
export function isDeliverablesMessage(message: UIMessage): boolean {
  return message.id.startsWith(SYNTHETIC_DELIVERABLES_MESSAGE_PREFIX);
}

/** result_file 卡片接受 url 直链与本地工作区路径；两者都可作为交付物收集。 */
function isDeliverableTarget(target: OpenTarget): boolean {
  // Only count targets that actually came from a write/artifact TOOL (or an
  // attachment source) — these carry high confidence (≥90). Free-text prose
  // mentions (assistant text = 65, tool-output text = 75) are scraped by regex
  // and routinely surface file/URL-shaped tokens that were never produced (e.g.
  // "参考 config.json", example links), which previously showed as nonexistent
  // "本轮交付文件" — especially URLs, which bypass the server exists-check.
  return (target.kind === "url" || target.kind === "file") && target.confidence >= 90;
}

function buildDeliverablesMessage(anchorMessageId: string, values: string[]): UIMessage {
  const id = `${SYNTHETIC_DELIVERABLES_MESSAGE_PREFIX}${anchorMessageId}`;
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "result_file",
        toolCallId: `${id}:result_file`,
        state: "output-available",
        input: {
          output_paths: values,
          label: "本轮交付文件",
        },
        output: "",
        callProviderMetadata: { opencode: { partId: `${id}:result_file` } },
      },
    ],
  };
}

function hasExplicitResultFile(round: RoundSlice): boolean {
  return round.messages.some((message) => (
    message.parts.some((part) => part.type === "dynamic-tool" && part.toolName === "result_file")
  ));
}

type RoundSlice = {
  /** 该轮在 messages 里的结束下标（inclusive）——汇总卡插在它之后。 */
  endIndex: number;
  /** 锚定消息 id（该轮最后一条消息的 id），用于生成稳定可去重的合成消息 id。 */
  anchorMessageId: string;
  /** 该轮覆盖的消息子集，用于提取交付物。 */
  messages: UIMessage[];
  /** 是否为最后一轮（最后一轮需等 run 结束才插卡）。 */
  isLast: boolean;
};

/**
 * 按 `role === "user"` 切分轮次：每轮 = 一个 user 消息 + 其后到下一个 user 之前的
 * assistant/system 消息。首个 user 之前的消息（少见）不构成完整一轮，忽略。
 */
function sliceRounds(messages: UIMessage[]): RoundSlice[] {
  const rounds: RoundSlice[] = [];
  let start = -1;
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role !== "user") continue;
    if (start !== -1) {
      const endIndex = index - 1;
      const anchor = messages[endIndex];
      if (anchor) {
        rounds.push({
          endIndex,
          anchorMessageId: anchor.id,
          messages: messages.slice(start, index),
          isLast: false,
        });
      }
    }
    start = index;
  }
  if (start !== -1) {
    const endIndex = messages.length - 1;
    const anchor = messages[endIndex];
    if (anchor) {
      rounds.push({
        endIndex,
        anchorMessageId: anchor.id,
        messages: messages.slice(start),
        isLast: true,
      });
    }
  }
  return rounds;
}

export type WithDeliverableCardsOptions = {
  /** 最后一轮是否已结束（liveStatus idle 且非 sending）；流式进行中不给最后一轮插卡。 */
  runFinished: boolean;
  /**
   * server 已核验的产物目标（带 `exists` 与归一后的相对路径）。卡片的文件行用它
   * 的 value，以保证与 {@link ResultFileRow} 的预览门控一致；未在其中出现（不存在
   * 或不可预览）的文件不入卡。
   */
  verifiedTargets: OpenTarget[];
  /**
   * 通过 `result_file` 工具显式登记的交付物目录（本地源路径或远程/历史 outbox）
   * （已是 `exists:true` 的可收集 OpenTarget）。这些是**意图驱动的显式交付**，与
   * 正则刮取互补：归入**最后一轮**（run 结束时），按 value 与刮取结果去重。
   */
  catalogTargets?: OpenTarget[];
  /** 后端明确声明支持按轮持久化 result_file 汇总；未声明时保留旧补卡逻辑。 */
  backendFinalizer?: boolean;
};

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}

function isPersistedFinalizerPart(part: UIMessage["parts"][number]): boolean {
  if (part.type !== "dynamic-tool" || part.toolName !== "result_file") return false;
  const opencode = objectField(part.callProviderMetadata, "opencode");
  return objectField(opencode, "mobileworkFinalizer") === true;
}

/** 若某轮已有后端汇总 part，隐藏该轮更早的主动 result_file，避免重复卡片。 */
function keepOnlyFinalizerResultFiles(messages: UIMessage[]): UIMessage[] {
  const rounds = sliceRounds(messages);
  const finalizerMessageIds = new Set<string>();
  const summarizedRoundMessageIds = new Set<string>();

  for (const round of rounds) {
    const finalizers = round.messages.filter((message) => message.parts.some(isPersistedFinalizerPart));
    if (finalizers.length === 0) continue;
    for (const message of round.messages) summarizedRoundMessageIds.add(message.id);
    for (const message of finalizers) finalizerMessageIds.add(message.id);
  }
  if (summarizedRoundMessageIds.size === 0) return messages;

  let changed = false;
  const next = messages.map((message) => {
    if (!summarizedRoundMessageIds.has(message.id)) return message;
    const parts = message.parts.filter((part) => {
      if (part.type !== "dynamic-tool" || part.toolName !== "result_file") return true;
      return finalizerMessageIds.has(message.id) && isPersistedFinalizerPart(part);
    });
    if (parts.length === message.parts.length) return message;
    changed = true;
    return { ...message, parts };
  });
  return changed ? next : messages;
}

/**
 * 在每个「有新交付物」的轮次末尾插入一条合成的「本轮交付文件」汇总消息。
 *
 * - 逐轮用 {@link deriveOpenTargets} 找出该轮提到的交付物，再用 `verifiedTargets`
 *   把文件对回**已核验、可预览**的产物（绝对路径 → 工作区相对路径），URL 则按派生
 *   值直接采用；按目标去重，只把**本轮新出现**的算作该轮产出。
 * - 文件不在 `verifiedTargets`（不存在 / 不可预览）时跳过，避免出现无「预览」按钮
 *   的死行；与右侧工作台「结果文件」列表口径一致（均经 mergeDeliverableOpenTargets）。
 * - 空轮（无新交付物）跳过，不插空卡。
 * - 最后一轮仅在 `runFinished` 为真时插卡，避免产出过程中卡片闪烁。
 */
export function withDeliverableCards(
  messages: UIMessage[],
  options: WithDeliverableCardsOptions,
): UIMessage[] {
  if (messages.length === 0) return messages;

  const persistedMessages = keepOnlyFinalizerResultFiles(messages);
  if (options.backendFinalizer === true) return persistedMessages;

  const rounds = sliceRounds(persistedMessages);
  if (rounds.length === 0) return persistedMessages;

  const verifiedFiles = options.verifiedTargets.filter(
    (target) => target.kind === "file" && isCollectibleArtifactTarget(target),
  );
  // 显式交付目录优先，与刮取核验结果按逻辑文件合并（同一 SSOT：
  // mergeDeliverableOpenTargets），避免 story.md 与 .mobilework/outbox/.../story.md
  // 因 id 不等价而双行；与右侧工作台「结果文件」列表口径一致。
  const catalogFiles = (options.catalogTargets ?? []).filter(
    (target) => target.kind === "file" && isCollectibleArtifactTarget(target),
  );
  const verifiedAll = mergeDeliverableOpenTargets({
    preferred: catalogFiles,
    supplemental: verifiedFiles,
  });

  const seen = new Set<string>();
  // endIndex → 该轮要插入的汇总消息
  const insertions = new Map<number, UIMessage>();

  rounds.forEach((round, roundIndex) => {
    if (hasExplicitResultFile(round)) return;

    const targets = deriveOpenTargets(round.messages).filter(isDeliverableTarget);
    const values: string[] = [];
    for (const target of targets) {
      if (target.kind === "url") {
        // URL 直链恒可预览（ResultFileRow 按 isHttp 放行），用派生值即可。
        const key = `url:${target.value.trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        values.push(target.value);
        continue;
      }
      const verified = matchFileTargetByPath(target.value, verifiedAll);
      if (!verified || seen.has(verified.id)) continue;
      seen.add(verified.id);
      values.push(verified.value);
    }

    // 显式交付目录归入最后一轮（run 结束时插卡）；seen 已按逻辑文件 id 记录，
    // 刮取命中目录项时不会再插第二行。
    const isFinalRound = roundIndex === rounds.length - 1;
    if (isFinalRound && catalogFiles.length) {
      for (const file of catalogFiles) {
        if (seen.has(file.id)) continue;
        seen.add(file.id);
        values.push(file.value);
      }
    }

    if (values.length === 0) return;
    if (round.isLast && !options.runFinished) return;

    insertions.set(round.endIndex, buildDeliverablesMessage(round.anchorMessageId, values));
  });

  if (insertions.size === 0) return persistedMessages;

  const next: UIMessage[] = [];
  for (let index = 0; index < persistedMessages.length; index += 1) {
    next.push(persistedMessages[index]!);
    const insertion = insertions.get(index);
    if (insertion) next.push(insertion);
  }
  return next;
}
