/**
 * 应用内快捷键组合的归一化 / 匹配 / 展示工具。
 * 组合串格式:小写 token 以 "+" 连接，顺序固定 mod → shift → alt → key，
 * 其中 "mod" 表示平台主修饰键(mac ⌘ / win·linux Ctrl),如 "mod+n"、"mod+shift+k"。
 */

export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
}

/** 主键归一化:字母/数字取小写;其余用 event.key 小写(如 "enter"、"/")。 */
function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key.toLowerCase();
}

/** 由 keydown 事件构造归一化组合串;非主键(纯修饰键)返回 null。 */
export function eventToCombo(event: KeyboardEvent, isMac = isMacPlatform()): string | null {
  const key = event.key;
  if (!key || key === "Meta" || key === "Control" || key === "Shift" || key === "Alt") {
    return null;
  }
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const tokens: string[] = [];
  if (mod) tokens.push("mod");
  if (event.shiftKey) tokens.push("shift");
  if (event.altKey) tokens.push("alt");
  tokens.push(normalizeKey(key));
  return tokens.join("+");
}

/** 判断 keydown 事件是否命中给定组合串。 */
export function matchesCombo(event: KeyboardEvent, combo: string, isMac = isMacPlatform()): boolean {
  const got = eventToCombo(event, isMac);
  return got !== null && got === combo;
}

const KEY_LABELS: Record<string, string> = {
  enter: "Enter",
  " ": "Space",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "Esc",
};

/** 组合串 → 展示文本(按平台渲染修饰键)。 */
export function formatCombo(combo: string, isMac = isMacPlatform()): string {
  const parts = combo.split("+").filter(Boolean);
  return parts
    .map((token) => {
      if (token === "mod") return isMac ? "⌘" : "Ctrl";
      if (token === "shift") return isMac ? "⇧" : "Shift";
      if (token === "alt") return isMac ? "⌥" : "Alt";
      const label = KEY_LABELS[token] ?? (token.length === 1 ? token.toUpperCase() : token);
      return label;
    })
    .join(isMac ? " " : "+");
}
