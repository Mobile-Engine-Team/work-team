import type { ComposerAttachment, ComposerDraft, ComposerPart } from "@/app/types";

import type { ComposerPastePart } from "../composer-state-store";
import { decodeComposerMentionValue, encodeComposerMentionValue } from "./mention-encoding";
import { parseSlashCommandInvocation } from "./slash-command";

export type BuildComposerDraftInput = {
  /** Editor-visible text (may include collapsed paste placeholders / mention tokens). */
  text: string;
  attachments: ComposerAttachment[];
  mentions: Record<string, "agent" | "file">;
  pasteParts: ComposerPastePart[];
};

/**
 * 把输入框可见文本 + mention/paste 状态折叠成发往会话引擎的 ComposerDraft。
 * SessionSurface（已有会话）与 NewTaskDraft（首发落地页）共用的单源实现——
 * 此前是两份逐字相同的 useCallback 拷贝。
 */
export function buildComposerDraft(input: BuildComposerDraftInput): ComposerDraft {
  const { text, attachments, mentions, pasteParts } = input;
  const parts: ComposerPart[] = text.split(/(\[pasted text [^\]]+\]|\[skill [^\]]+\]|@[^\s@]+)/).flatMap((segment) => {
    if (!segment) return [] as ComposerDraft["parts"];
    const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
    if (pasteMatch) {
      const target = pasteParts.find((item) => item.label === pasteMatch[1]);
      if (target) {
        return [{ type: "paste", id: target.id, label: target.label, text: target.text, lines: target.lines }];
      }
    }
    const skillMatch = segment.match(/^\[skill (.+)\]$/);
    if (skillMatch?.[1]) {
      return [{ type: "skill", name: skillMatch[1] } satisfies ComposerDraft["parts"][number]];
    }
    if (segment.startsWith("@")) {
      const value = decodeComposerMentionValue(segment.slice(1));
      const kind = mentions[value];
      if (kind === "agent") return [{ type: "agent", name: value } satisfies ComposerDraft["parts"][number]];
      if (kind === "file") return [{ type: "file", path: value, label: value } satisfies ComposerDraft["parts"][number]];
    }
    return [{ type: "text", text: segment } satisfies ComposerDraft["parts"][number]];
  });
  // Expand paste placeholders in resolvedText so the model receives
  // the actual pasted content instead of "[pasted text <label>]".
  let resolved = text;
  for (const part of pasteParts) {
    resolved = resolved.replace(`[pasted text ${part.label}]`, part.text);
  }
  for (const value of Object.keys(mentions)) {
    resolved = resolved.replaceAll(`@${encodeComposerMentionValue(value)}`, `@${value}`);
  }
  const slashCommand = parseSlashCommandInvocation(resolved);
  return {
    mode: "prompt",
    parts,
    attachments,
    text,
    resolvedText: resolved,
    command: slashCommand ?? undefined,
  };
}
