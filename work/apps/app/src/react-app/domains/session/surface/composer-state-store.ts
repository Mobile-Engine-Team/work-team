import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { create } from "zustand";
import { createComposerEnhancementActions, type ComposerEnhancementActions } from "./composer/prompt-enhancement-state";
import {
  editedDraftFields,
  emptyDraftFields,
  type ComposerDraftFields,
  type ComposerPastePart,
} from "./composer/composer-draft-state";
import {
  emptyProjectionFields,
  type ComposerProjectionFields,
  type ComposerToolState,
} from "./composer/composer-projection-state";
import {
  createComposerSendAttemptActions,
  type ComposerSendAttemptActions,
  type ComposerSendAttemptFields,
} from "./composer/send-attempt-store";
import { emptyEnhancementFields, type ComposerEnhancementFields } from "./composer/enhancement-state";
import {
  applyKnowledgeSelectionToggle,
  normalizeKnowledgeSelection,
} from "@/react-app/domains/session/knowledge-binding";

import type { ComposerAttachment } from "../../../../app/types";

export type { ComposerPastePart, ComposerToolState };

/**
 * 输入框状态 = 用户草稿 + 系统投影 + 增强运行态 + 发送尝试。
 *
 * 只有草稿携带版本（`draftRevision`）。投影刷新、增强清理、发送尝试都不推进它，
 * 因此「后台回写」不再能让在途发送失效。
 */
export type ComposerSessionState = ComposerDraftFields & ComposerProjectionFields & ComposerEnhancementFields;

export type ComposerStateStore = ComposerSendAttemptFields & ComposerSendAttemptActions & ComposerEnhancementActions & {
  sessions: Record<string, ComposerSessionState>;
  setDraft: (sessionId: string, draft: string) => void;
  setAttachments: (sessionId: string, attachments: ComposerAttachment[]) => void;
  setMentions: (sessionId: string, mentions: Record<string, "agent" | "file">) => void;
  setPasteParts: (sessionId: string, pasteParts: ComposerPastePart[]) => void;
  toggleToolSelection: (sessionId: string, toolId: string, selected: boolean) => void;
  reconcileToolSelection: (sessionId: string, tools: ComposerToolState[]) => void;
  toggleKnowledgeBaseSelection: (sessionId: string, knowledgeBaseId: string, selected: boolean) => void;
  /** 服务端真相回填（打开会话读回 metadata.kn_id）：整体替换，非追加。 */
  setSelectedKnowledgeBaseIds: (sessionId: string, knowledgeBaseIds: string[]) => void;
  /** 把 fromScope 的工具选择显式转移到 toScope（如首页草稿 → 新建会话），toScope 标记为已种子。 */
  transferToolSelection: (fromScope: string, toScope: string) => void;
  /** 把 fromScope 的知识库选择显式转移到 toScope（如首页草稿 → 新建会话）。 */
  transferKnowledgeBaseSelection: (fromScope: string, toScope: string) => void;
  replaceComposerContent: (sessionId: string, draft: string) => void;
  clearComposerContent: (sessionId: string) => void;
  /** 失败/取消时回填认领的输入内容（一次内容写入，推进草稿版本）。 */
  restoreComposerContent: (
    sessionId: string,
    content: {
      text: string;
      attachments: ComposerAttachment[];
      mentions: Record<string, "agent" | "file">;
      pasteParts: ComposerPastePart[];
    },
  ) => void;
};

const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];
const EMPTY_MENTIONS: Record<string, "agent" | "file"> = {};
const EMPTY_PASTE_PARTS: ComposerPastePart[] = [];
const EMPTY_TOOL_IDS: string[] = [];
const EMPTY_KNOWLEDGE_BASE_IDS: string[] = [];

function createEmptyComposerSession(): ComposerSessionState {
  return { ...emptyDraftFields(), ...emptyProjectionFields(), ...emptyEnhancementFields() };
}

function getWritableSession(state: ComposerStateStore, sessionId: string): ComposerSessionState {
  return state.sessions[sessionId] ?? createEmptyComposerSession();
}

export const useComposerStateStore = create<ComposerStateStore>((set, get) => ({
  ...createComposerSendAttemptActions(set, get),
  ...createComposerEnhancementActions(set, get),
  attempts: {},
  sessions: {},
  setDraft: (sessionId, draft) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.draft === draft) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, ...editedDraftFields(current), draft } } };
  }),
  setAttachments: (sessionId, attachments) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.attachments === attachments) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, ...editedDraftFields(current), attachments } } };
  }),
  setMentions: (sessionId, mentions) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.mentions === mentions) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, ...editedDraftFields(current), mentions } } };
  }),
  setPasteParts: (sessionId, pasteParts) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.pasteParts === pasteParts) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, ...editedDraftFields(current), pasteParts } } };
  }),
  toggleToolSelection: (sessionId, toolId, selected) => set((state) => {
    const current = getWritableSession(state, sessionId);
    const isSelected = current.selectedToolIds.includes(toolId);
    const selectedToolIds = selected === isSelected
      ? current.selectedToolIds
      : selected
        ? [...current.selectedToolIds, toolId]
        : current.selectedToolIds.filter((id) => id !== toolId);
    // 工具栏绿点：至少有一个「已连接且已开启」的工具（selected ⊆ connected）。
    const hasLinkedTools = selectedToolIds.length > 0;
    // 用户手动调整即视为已种子。
    if (
      selectedToolIds === current.selectedToolIds
      && current.hasLinkedTools === hasLinkedTools
      && current.seeded
    ) {
      return state;
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...current, selectedToolIds, hasLinkedTools, seeded: true },
      },
    };
  }),
  reconcileToolSelection: (sessionId, tools) => set((state) => {
    const current = getWritableSession(state, sessionId);
    const connectionById = new Map(tools.map((tool) => [tool.id, tool.connected]));

    let selectedToolIds: string[];
    if (!current.seeded) {
      // 首次种子:默认全不选(工具按需启用,未选用的不会下发给 agent)。
      selectedToolIds = [];
    } else {
      // 已种子:只剔除列表中明确标记为断开的工具。异步注册表重载期间暂时
      // 缺失的条目必须保留,否则工具恢复后会话开关会被永久自动关闭。
      selectedToolIds = current.selectedToolIds.filter((id) => connectionById.get(id) !== false);
    }

    // 空快照视为异步重载中，保留上次绿点以免工具栏闪断。
    // 绿点语义：已连接且已开启（selected 且 connected），不是「仅已连接」。
    const hasLinkedTools = tools.length === 0
      ? current.hasLinkedTools
      : selectedToolIds.some((id) => connectionById.get(id) === true);

    const unchanged =
      current.seeded
      && selectedToolIds.length === current.selectedToolIds.length
      && selectedToolIds.every((id, i) => id === current.selectedToolIds[i])
      && current.hasLinkedTools === hasLinkedTools;
    if (unchanged) return state;

    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...current, selectedToolIds, hasLinkedTools, seeded: true },
      },
    };
  }),
  toggleKnowledgeBaseSelection: (sessionId, knowledgeBaseId, selected) => set((state) => {
    const current = getWritableSession(state, sessionId);
    // 远程多选基础上：本地可多选、灵犀可多选，但本地与第三方灵犀互斥
    // （见 knowledge-binding.applyKnowledgeSelectionToggle）。
    const selectedKnowledgeBaseIds = applyKnowledgeSelectionToggle(
      current.selectedKnowledgeBaseIds,
      knowledgeBaseId,
      selected,
    );
    if (selectedKnowledgeBaseIds === current.selectedKnowledgeBaseIds) {
      return state;
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...current, selectedKnowledgeBaseIds: [...selectedKnowledgeBaseIds] },
      },
    };
  }),
  setSelectedKnowledgeBaseIds: (sessionId, knowledgeBaseIds) => set((state) => {
    const current = getWritableSession(state, sessionId);
    // 完整恢复时去重，并按本地/灵犀互斥规范化（见 knowledge-binding.normalizeKnowledgeSelection）。
    const nextIds = normalizeKnowledgeSelection(knowledgeBaseIds);
    if (
      current.selectedKnowledgeBaseIds.length === nextIds.length
      && current.selectedKnowledgeBaseIds.every((id, i) => id === nextIds[i])
    ) {
      return state;
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...current, selectedKnowledgeBaseIds: nextIds },
      },
    };
  }),
  transferToolSelection: (fromScope, toScope) => set((state) => {
    if (fromScope === toScope) return state;
    const source = state.sessions[fromScope];
    if (!source) return state;
    const target = getWritableSession(state, toScope);
    return {
      sessions: {
        ...state.sessions,
        [toScope]: {
          ...target,
          selectedToolIds: [...source.selectedToolIds],
          hasLinkedTools: source.hasLinkedTools,
          seeded: true,
        },
      },
    };
  }),
  transferKnowledgeBaseSelection: (fromScope, toScope) => set((state) => {
    if (fromScope === toScope) return state;
    const source = state.sessions[fromScope];
    if (!source) return state;
    const target = getWritableSession(state, toScope);
    return {
      sessions: {
        ...state.sessions,
        [toScope]: { ...target, selectedKnowledgeBaseIds: [...source.selectedKnowledgeBaseIds] },
      },
    };
  }),
  replaceComposerContent: (sessionId, draft) => set((state) => {
    const current = getWritableSession(state, sessionId);
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          ...editedDraftFields(current),
          draft,
          attachments: [],
          mentions: {},
          pasteParts: [],
          selectedToolIds: [],
          hasLinkedTools: current.hasLinkedTools,
          // 替换输入内容时保留已选知识库，避免多轮对话中绑定关系丢失。
          selectedKnowledgeBaseIds: current.selectedKnowledgeBaseIds,
          seeded: true,
        },
      },
    };
  }),
  clearComposerContent: (sessionId) => set((state) => {
    const current = state.sessions[sessionId];
    if (!current) return state;
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          ...editedDraftFields(current),
          draft: "",
          attachments: [],
          mentions: {},
          pasteParts: [],
        },
      },
    };
  }),
  restoreComposerContent: (sessionId, content) => set((state) => {
    const current = getWritableSession(state, sessionId);
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...current,
          ...editedDraftFields(current),
          draft: content.text,
          attachments: content.attachments,
          mentions: content.mentions,
          pasteParts: content.pasteParts,
        },
      },
    };
  }),
}));

export function getComposerDraft(state: ComposerStateStore, sessionId: string): string {
  return state.sessions[sessionId]?.draft ?? "";
}

export function getComposerDraftRevision(state: ComposerStateStore, sessionId: string): number {
  return state.sessions[sessionId]?.draftRevision ?? 0;
}

export function getComposerAttachments(state: ComposerStateStore, sessionId: string): ComposerAttachment[] {
  return state.sessions[sessionId]?.attachments ?? EMPTY_ATTACHMENTS;
}

export function getComposerMentions(state: ComposerStateStore, sessionId: string): Record<string, "agent" | "file"> {
  return state.sessions[sessionId]?.mentions ?? EMPTY_MENTIONS;
}

export function getComposerPasteParts(state: ComposerStateStore, sessionId: string): ComposerPastePart[] {
  return state.sessions[sessionId]?.pasteParts ?? EMPTY_PASTE_PARTS;
}

export function getComposerSelectedToolIds(state: ComposerStateStore, sessionId: string): string[] {
  return state.sessions[sessionId]?.selectedToolIds ?? EMPTY_TOOL_IDS;
}

export function getComposerHasLinkedTools(state: ComposerStateStore, sessionId: string): boolean {
  return state.sessions[sessionId]?.hasLinkedTools ?? false;
}

export function getComposerSelectedKnowledgeBaseIds(state: ComposerStateStore, sessionId: string): string[] {
  return state.sessions[sessionId]?.selectedKnowledgeBaseIds ?? EMPTY_KNOWLEDGE_BASE_IDS;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useComposerStateStore.setState({ sessions: {}, attempts: {} });
});
