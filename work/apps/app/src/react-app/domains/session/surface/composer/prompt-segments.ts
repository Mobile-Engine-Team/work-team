import { decodeComposerMentionValue } from "./mention-encoding";

export type ComposerPromptSegment =
  | { type: "text"; raw: string }
  | { type: "skill" | "command"; raw: string; name: string }
  | { type: "mention"; raw: string; name: string; kind: "agent" | "file" }
  | { type: "paste"; raw: string; name: string; lines: number };

/** Shared by Lexical rendering and enhancement; serialized chips are not prose. */
export function parseComposerPrompt(
  value: string,
  mentions: Record<string, "agent" | "file">,
  pastedText: Array<{ label: string; lines: number }> = [],
): ComposerPromptSegment[] {
  const result: ComposerPromptSegment[] = [];
  const command = value.match(/^\/(\S+)\s(.*)$/s);
  if (command?.[1]) {
    result.push({ type: "command", raw: `/${command[1]}`, name: command[1] }, { type: "text", raw: " " });
    value = command[2];
  }
  const pastes = new Map(pastedText.map((part) => [part.label, part]));
  for (const raw of value.split(/(\[pasted text [^\]]+\]|\[skill [^\]]+\]|@[^\s@]+)/)) {
    if (!raw) continue;
    const pasted = raw.match(/^\[pasted text (.+)\]$/);
    const paste = pasted?.[1] ? pastes.get(pasted[1]) : undefined;
    if (paste) { result.push({ type: "paste", raw, name: paste.label, lines: paste.lines }); continue; }
    const skill = raw.match(/^\[skill (.+)\]$/);
    if (skill?.[1]) { result.push({ type: "skill", raw, name: skill[1] }); continue; }
    if (raw.startsWith("@")) {
      const name = decodeComposerMentionValue(raw.slice(1));
      const kind = mentions[name];
      if (kind) { result.push({ type: "mention", raw, name, kind }); continue; }
    }
    result.push({ type: "text", raw });
  }
  return result;
}

export function protectPromptSegments(segments: ComposerPromptSegment[], requestId: string) {
  const originals = new Map<string, string>();
  const text = segments.map((segment) => {
    if (segment.type === "text") return segment.raw;
    const marker = `{{MW_REF_${requestId}_${originals.size + 1}}}`;
    originals.set(marker, segment.raw);
    return marker;
  }).join("");
  return { input: { text, protectedTokens: [...originals.keys()] }, originals };
}

export function restorePromptReferences(text: string, originals: Map<string, string>): string {
  for (const [marker, raw] of originals) text = text.replaceAll(marker, raw);
  return text;
}
