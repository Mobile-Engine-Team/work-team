/** @jsxImportSource react */
import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer.js";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin.js";
import { ContentEditable } from "@lexical/react/LexicalContentEditable.js";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary.js";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin.js";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin.js";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import {
  $applyNodeReplacement,
  $createRangeSelection,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  HISTORY_PUSH_TAG,
  SKIP_DOM_SELECTION_TAG,
  $getSelection,
  $setSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_LEFT_COMMAND,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
  type SerializedTextNode,
  type Spread,
  TextNode,
  type EditorConfig,
  type NodeKey,
} from "lexical";
import type { InitialConfigType } from "@lexical/react/LexicalComposer.js";
import { decodeComposerMentionValue, encodeComposerMentionValue } from "./mention-encoding";
import { parseComposerPrompt } from "./prompt-segments";
import {
  getSkillPickerFallbackIconLabel,
  skillPickerIconImageClassName,
  skillPickerSlashIconTileClassName,
  type SkillChipIconVisual,
} from "./skill-picker-dialog.presentation";
import {
  shouldSkipSyncPluginUpdate,
  shouldUpdateSkillChipLabels,
  computeForceRebuild,
} from "./sync-plugin-guard";

import { t } from "@/i18n";
import { COMPACTION_COMMAND_ICON_URL } from "@/components/context-compaction-icon";
import { isCompactCommand, COMPACT_COMMAND_NAME } from "./slash-command";

import type { SendMessageShortcut } from "@/react-app/kernel/local-provider";

const SVG_NS = "http://www.w3.org/2000/svg";
// 文件胶囊图标与 hover × 图标,路径取自高保真「文件胶囊 / 文件胶囊-hover」SVG(viewBox 对齐 8 5 14 14)。
const FILE_CHIP_ICON_PATH =
  "M18.44084735,18.11298224169922L11.53740165,18.11298224169922C10.68990469,18.11298224169922,10.00390625,17.425996241699217,10.00390625,16.57948724169922L10.00390625,7.3750552416992186C10.00390625,6.527558091699219,10.68990469,5.840077899399219,11.53740165,5.840077899399219L16.13937045,5.840077899399219C16.65251115,5.832669727499219,16.85697695,5.850943259699219,16.90685895,5.850943259699219L16.90685895,5.840077899399219L19.97434425,8.908550941699218L19.97434425,16.57948724169922C19.974838249999998,17.425996241699217,19.28883935,18.11298224169922,18.44084735,18.11298224169922ZM16.90735195,6.6075663516992185L16.90735195,8.141062241699219C16.90735195,8.565304541699218,17.250104450000002,8.908550941699218,17.673358450000002,8.908550941699218L19.208336850000002,8.908550941699218L16.90735195,6.6075663516992185ZM19.20833495,9.676039241699218L17.673358450000002,9.676039241699218C16.82684855,9.676039241699218,16.13986255,8.989053041699218,16.13986255,8.141062241699219C16.13986255,8.141062241699219,16.12158875,7.525688441699218,16.12899735,6.607566471699219L11.53740165,6.607566471699219C11.11414705,6.607566471699219,10.7699132,6.950318841699219,10.7699132,7.3750552416992186L10.7699132,16.579486241699218C10.7699132,17.00274124169922,11.11414705,17.34697424169922,11.53740165,17.34697424169922L18.44084735,17.34697424169922C18.86410335,17.34697424169922,19.208336850000002,17.002740241699218,19.208336850000002,16.579486241699218L19.20833495,9.676039241699218Z";
const CLOSE_CHIP_ICON_PATH =
  "M14.99998975517578,12.804323155175782C14.99998975517578,12.804323155175782,17.69140335517578,15.49573705517578,17.69140335517578,15.49573705517578C17.69140335517578,15.49573705517578,18.49573705517578,14.691403355175781,18.49573705517578,14.691403355175781C18.49573705517578,14.691403355175781,15.804323155175782,11.99998975517578,15.804323155175782,11.99998975517578C15.804323155175782,11.99998975517578,18.49573705517578,9.308576105175781,18.49573705517578,9.308576105175781C18.49573705517578,9.308576105175781,17.69140335517578,8.504242362381781,17.69140335517578,8.504242362381781C17.69140335517578,8.504242362381781,14.99998975517578,11.195656055175782,14.99998975517578,11.195656055175782C14.99998975517578,11.195656055175782,12.30855286517578,8.504219055175781,12.30855286517578,8.504219055175781C12.30855286517578,8.504219055175781,11.504219055175781,9.30855286517578,11.504219055175781,9.30855286517578C11.504219055175781,9.30855286517578,14.195656055175782,11.99998975517578,14.195656055175782,11.99998975517578C14.195656055175782,11.99998975517578,11.504219055175781,14.691426755175781,11.504219055175781,14.691426755175781C11.504219055175781,14.691426755175781,12.30855286517578,15.49576045517578,12.30855286517578,15.49576045517578C12.30855286517578,15.49576045517578,14.99998975517578,12.804323155175782,14.99998975517578,12.804323155175782Z";

function mentionChipBasename(value: string) {
  return value.split(/[\\/]/).pop() || value;
}

// 文件引用胶囊:紫色浅底(#7262FD@10%)+ 文件图标 + 文件名,hover 时前导图标切换为 × 可点击移除。
// 对齐高保真「文件胶囊 / 文件胶囊-hover」。agent 提及沿用旧的蓝色胶囊。
function createMentionChipDom(value: string, kind: "agent" | "file") {
  const dom = document.createElement("span");
  dom.contentEditable = "false";
  dom.setAttribute("spellcheck", "false");
  dom.title = `@${value}`;

  if (kind === "agent") {
    dom.className =
      "inline-flex items-center rounded-full border border-sky-6/35 bg-sky-3/20 px-2.5 py-1 text-xs font-medium text-sky-11";
    dom.textContent = `@${value}`;
    return dom;
  }

  dom.className =
    "group mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-[4px] bg-[rgba(114,98,253,0.10)] py-0.5 pl-1.5 pr-2 align-middle text-sm leading-5 text-[color:var(--mw-gray-2)]";
  // 承载原始 mention 值：点击委托据此在当前会话打开该引用的工作台预览
  // （见 handleChipButtonPointer）。与 × 按钮的 data-mention-remove 分工不同。
  dom.dataset.mentionChip = value;

  const lead = document.createElement("span");
  lead.className = "relative flex h-3.5 w-3.5 shrink-0 items-center justify-center";

  const fileIcon = document.createElementNS(SVG_NS, "svg");
  fileIcon.setAttribute("viewBox", "8 5 14 14");
  fileIcon.setAttribute("fill", "currentColor");
  fileIcon.setAttribute("class", "h-3.5 w-3.5 group-hover:hidden");
  fileIcon.setAttribute("aria-hidden", "true");
  const filePath = document.createElementNS(SVG_NS, "path");
  filePath.setAttribute("d", FILE_CHIP_ICON_PATH);
  fileIcon.append(filePath);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "hidden h-3.5 w-3.5 items-center justify-center group-hover:flex";
  remove.dataset.mentionRemove = value;
  remove.title = "移除引用";
  remove.setAttribute("aria-label", "移除引用");
  const closeIcon = document.createElementNS(SVG_NS, "svg");
  closeIcon.setAttribute("viewBox", "8 5 14 14");
  closeIcon.setAttribute("fill", "currentColor");
  closeIcon.setAttribute("class", "h-3.5 w-3.5");
  closeIcon.setAttribute("aria-hidden", "true");
  const closePath = document.createElementNS(SVG_NS, "path");
  closePath.setAttribute("d", CLOSE_CHIP_ICON_PATH);
  closeIcon.append(closePath);
  remove.append(closeIcon);

  lead.append(fileIcon, remove);

  const text = document.createElement("span");
  text.className = "max-w-[220px] truncate";
  text.textContent = mentionChipBasename(value);

  dom.append(lead, text);
  return dom;
}

function createCloseChipButton(name: string, kind: "skill" | "command" = "skill") {
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "hidden h-4 w-4 items-center justify-center group-hover:flex";
  if (kind === "command") remove.dataset.commandRemove = name;
  else remove.dataset.skillRemove = name;
  remove.setAttribute("aria-label", kind === "command" ? t("composer.remove_command") : t("composer.remove_skill"));
  const closeIcon = document.createElementNS(SVG_NS, "svg");
  closeIcon.setAttribute("viewBox", "8 5 14 14");
  closeIcon.setAttribute("fill", "currentColor");
  closeIcon.setAttribute("class", "h-3.5 w-3.5");
  closeIcon.setAttribute("aria-hidden", "true");
  const closePath = document.createElementNS(SVG_NS, "path");
  closePath.setAttribute("d", CLOSE_CHIP_ICON_PATH);
  closeIcon.append(closePath);
  remove.append(closeIcon);
  return remove;
}

function skillChipIconClassName(toneClassName?: string) {
  return `${skillPickerSlashIconTileClassName} ${toneClassName ?? ""} group-hover:hidden`;
}

function fillSkillChipIcon(
  icon: HTMLElement,
  iconSrc: string | undefined,
  fallbackLabel: string,
  toneClassName?: string,
) {
  icon.className = skillChipIconClassName(toneClassName);
  icon.replaceChildren();
  if (iconSrc) {
    const img = document.createElement("img");
    img.src = iconSrc;
    img.alt = "";
    img.draggable = false;
    img.className = skillPickerIconImageClassName;
    img.addEventListener("error", () => {
      img.remove();
      icon.style.background = "";
      icon.textContent = fallbackLabel;
    });
    icon.style.background = "transparent";
    icon.append(img);
    return;
  }
  icon.style.background = "";
  icon.textContent = fallbackLabel;
}

function createSkillChipDom(input: {
  skillName: string;
  label: string;
  iconSrc?: string;
  iconTone?: string;
  fallbackLabel: string;
}) {
  const dom = document.createElement("span");
  dom.contentEditable = "false";
  dom.setAttribute("spellcheck", "false");
  dom.className =
    "group mx-0.5 inline-flex items-center gap-1 rounded-[4px] border border-violet-6/35 bg-violet-3/20 py-0.5 pl-1.5 pr-2 align-middle text-xs font-medium text-violet-11";

  const lead = document.createElement("span");
  lead.className = "relative flex h-4 w-4 shrink-0 items-center justify-center";

  const icon = document.createElement("span");
  icon.dataset.skillChipIcon = "true";
  fillSkillChipIcon(icon, input.iconSrc, input.fallbackLabel, input.iconTone);

  const remove = createCloseChipButton(input.skillName);
  lead.append(icon, remove);

  const text = document.createElement("span");
  text.className = "max-w-[220px] truncate";
  text.dataset.skillChipLabel = "true";
  text.textContent = input.label;

  dom.append(lead, text);
  return dom;
}

type EditorProps = {
  value: string;
  mentions: Record<string, "agent" | "file">;
  /** 技能名 -> 展示名（中文名等），胶囊渲染用；草稿里仍保留真实技能名。 */
  skillDisplayNames?: Record<string, string>;
  /** 技能名 -> 胶囊前置图标（图片地址 + 与选择面板一致的色砖）。 */
  skillChipIcons?: Record<string, SkillChipIconVisual>;
  pastedText?: Array<{ label: string; lines: number }>;
  disabled: boolean;
  /** 无参数压缩指令选中后只锁正文，标签仍可删除，发送仍可使用。 */
  inputLocked?: boolean;
  onRemoveCommand?: () => void;
  placeholder: string;
  sendMessageShortcut?: SendMessageShortcut;
  historyRevision?: number;
  onChange: (value: string) => void;
  onSubmit: () => void | Promise<void>;
  onExpandPastedText?: (label: string) => void;
  onRemoveMention?: (value: string) => void;
  /** 点击文件引用胶囊主体：打开该引用的工作台预览（未注入时胶囊保持纯展示）。 */
  onOpenMention?: (value: string) => void;
  onRemoveSkill?: (name: string) => void;
  onPaste?: React.ClipboardEventHandler<HTMLDivElement>;
  onPasteText?: (text: string) => void;
  onDrop?: React.DragEventHandler<HTMLDivElement>;
  onDragOver?: React.DragEventHandler<HTMLDivElement>;
  onDragLeave?: React.DragEventHandler<HTMLDivElement>;
};

type SerializedComposerMentionNode = Spread<
  {
    mentionValue: string;
    mentionKind: "agent" | "file";
    type: "composer-mention";
    version: 1;
  },
  SerializedTextNode
>;

type SerializedComposerSlashCommandNode = Spread<
  {
    commandName: string;
    type: "composer-slash-command";
    version: 1;
  },
  SerializedTextNode
>;

type SerializedComposerSkillNode = Spread<
  {
    skillName: string;
    skillDisplayName?: string;
    type: "composer-skill";
    version: 1;
  },
  SerializedTextNode
>;

class ComposerMentionNode extends TextNode {
  __value: string;
  __kind: "agent" | "file";

  static override getType() {
    return "composer-mention";
  }

  static override clone(node: ComposerMentionNode) {
    return new ComposerMentionNode(node.__value, node.__kind, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerMentionNode) {
    return $createComposerMentionNode(serializedNode.mentionValue, serializedNode.mentionKind);
  }

  constructor(value = "", kind: "agent" | "file" = "file", key?: NodeKey) {
    super(`@${encodeComposerMentionValue(value)}`, key);
    this.__value = value;
    this.__kind = kind;
  }

  override exportJSON(): SerializedComposerMentionNode {
    return {
      ...super.exportJSON(),
      mentionValue: this.__value,
      mentionKind: this.__kind,
      type: "composer-mention",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    return createMentionChipDom(this.__value, this.__kind);
  }

  override updateDOM(prevNode: ComposerMentionNode, _dom: HTMLElement) {
    // 胶囊内含 hover 交互结构,值/类型变化时整块重建(返回 true 让 Lexical 重新调用 createDOM)。
    return prevNode.__value !== this.__value || prevNode.__kind !== this.__kind;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerMentionNode(value: string, kind: "agent" | "file") {
  return $applyNodeReplacement(new ComposerMentionNode(value, kind));
}

class ComposerSlashCommandNode extends TextNode {
  __commandName: string;

  static override getType() {
    return "composer-slash-command";
  }

  static override clone(node: ComposerSlashCommandNode) {
    return new ComposerSlashCommandNode(node.__commandName, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerSlashCommandNode) {
    return $createComposerSlashCommandNode(serializedNode.commandName);
  }

  constructor(commandName = "", key?: NodeKey) {
    super(`/${commandName}`, key);
    this.__commandName = commandName;
  }

  override exportJSON(): SerializedComposerSlashCommandNode {
    return {
      ...super.exportJSON(),
      commandName: this.__commandName,
      type: "composer-slash-command",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    const dom = document.createElement("span");
    if (isCompactCommand(this.__commandName)) {
      dom.className = "group inline-flex h-[34px] items-center gap-[5px] rounded-[4px] border border-[var(--mw-command-chip-border)] bg-[var(--mw-command-chip-bg)] px-2 py-1 align-middle text-sm leading-6 text-[var(--mw-gray-1)]";
      const icon = document.createElement("img");
      icon.src = COMPACTION_COMMAND_ICON_URL;
      icon.alt = "";
      icon.draggable = false;
      icon.className = "size-5 shrink-0 object-contain group-hover:invisible group-focus-within:invisible";
      const lead = document.createElement("span");
      lead.className = "relative inline-flex size-5 shrink-0 items-center justify-center";
      const remove = createCloseChipButton(this.__commandName, "command");
      remove.className = "absolute inset-0 flex size-5 cursor-pointer items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100";
      lead.append(icon, remove);
      const label = document.createElement("span");
      label.textContent = COMPACT_COMMAND_NAME;
      dom.append(lead, label);
    } else {
      dom.className = "inline-flex items-center rounded-full border border-violet-6/35 bg-violet-3/20 px-2.5 py-1 text-xs font-medium text-violet-11";
      dom.textContent = `/${this.__commandName}`;
    }
    dom.contentEditable = "false";
    dom.setAttribute("spellcheck", "false");
    dom.title = `/${this.__commandName}`;
    return dom;
  }

  override updateDOM(prevNode: ComposerSlashCommandNode) {
    return prevNode.__commandName !== this.__commandName;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerSlashCommandNode(commandName: string) {
  return $applyNodeReplacement(new ComposerSlashCommandNode(commandName));
}

class ComposerSkillNode extends TextNode {
  __skillName: string;
  __displayName?: string;
  __iconSrc?: string;
  __iconTone?: string;

  static override getType() {
    return "composer-skill";
  }

  static override clone(node: ComposerSkillNode) {
    return new ComposerSkillNode(
      node.__skillName,
      node.__displayName,
      node.__iconSrc,
      node.__iconTone,
      node.__key,
    );
  }

  static override importJSON(serializedNode: SerializedComposerSkillNode) {
    return $createComposerSkillNode(serializedNode.skillName, serializedNode.skillDisplayName);
  }

  constructor(
    skillName = "",
    displayName?: string,
    iconSrc?: string,
    iconTone?: string,
    key?: NodeKey,
  ) {
    super(`[skill ${skillName}]`, key);
    this.__skillName = skillName;
    this.__displayName = displayName;
    this.__iconSrc = iconSrc;
    this.__iconTone = iconTone;
  }

  override exportJSON(): SerializedComposerSkillNode {
    return {
      ...super.exportJSON(),
      skillName: this.__skillName,
      skillDisplayName: this.__displayName,
      type: "composer-skill",
      version: 1,
    };
  }

  // 胶囊展示与技能选择面板一致：优先展示名（中文名），无则回退真实技能名。
  chipLabel() {
    return this.__displayName?.trim() || this.__skillName;
  }

  override createDOM(_config: EditorConfig) {
    return createSkillChipDom({
      skillName: this.__skillName,
      label: this.chipLabel(),
      iconSrc: this.__iconSrc,
      iconTone: this.__iconTone,
      fallbackLabel: getSkillPickerFallbackIconLabel(this.__skillName, this.__displayName),
    });
  }

  override updateDOM(prevNode: ComposerSkillNode, dom: HTMLElement) {
    if (prevNode.__skillName !== this.__skillName || prevNode.__displayName !== this.__displayName) {
      const label = dom.querySelector("[data-skill-chip-label]");
      if (label) label.textContent = this.chipLabel();
      const remove = dom.querySelector("button[data-skill-remove]");
      if (remove instanceof HTMLButtonElement) remove.dataset.skillRemove = this.__skillName;
    }
    if (
      prevNode.__iconSrc !== this.__iconSrc ||
      prevNode.__iconTone !== this.__iconTone ||
      prevNode.__displayName !== this.__displayName
    ) {
      const icon = dom.querySelector("[data-skill-chip-icon]");
      if (icon instanceof HTMLElement) {
        fillSkillChipIcon(
          icon,
          this.__iconSrc,
          getSkillPickerFallbackIconLabel(this.__skillName, this.__displayName),
          this.__iconTone,
        );
      }
    }
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerSkillNode(
  skillName: string,
  displayName?: string,
  iconSrc?: string,
  iconTone?: string,
) {
  return $applyNodeReplacement(new ComposerSkillNode(skillName, displayName, iconSrc, iconTone));
}

function pastedTextChipLabel(lines: number) {
  return `Pasted · ${lines} line${lines === 1 ? "" : "s"}`;
}

function createPastedTextChipDom(label: string, lines: number) {
  const dom = document.createElement("span");
  dom.className = "inline-flex items-center gap-1 rounded-full border border-amber-6/35 bg-amber-3/15 px-2.5 py-1 text-xs font-medium text-amber-11";
  dom.contentEditable = "false";
  dom.setAttribute("spellcheck", "false");
  dom.title = `Pasted text · ${label}`;

  const text = document.createElement("span");
  text.textContent = pastedTextChipLabel(lines);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-amber-10 transition-colors hover:bg-amber-4 hover:text-amber-12";
  button.title = "Expand pasted text";
  button.setAttribute("aria-label", "Expand pasted text");
  button.dataset.pastedExpandLabel = label;

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("class", "h-3 w-3");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M5 3h8v8h-1.5V5.56l-7.97 7.97-1.06-1.06 7.97-7.97H5V3Z");
  svg.append(path);
  button.append(svg);
  dom.append(text, button);
  return dom;
}

function updatePastedTextChipDom(dom: HTMLElement, label: string, lines: number) {
  const text = dom.firstElementChild;
  if (text) text.textContent = pastedTextChipLabel(lines);
  const button = dom.querySelector("button[data-pasted-expand-label]");
  if (button instanceof HTMLButtonElement) {
    button.dataset.pastedExpandLabel = label;
  }
  dom.title = `Pasted text · ${label}`;
}

type SerializedComposerPastedTextNode = Spread<
  {
    pastedLabel: string;
    pastedLines: number;
    type: "composer-pasted-text";
    version: 1;
  },
  SerializedTextNode
>;

class ComposerPastedTextNode extends TextNode {
  __pastedLabel: string;
  __pastedLines: number;

  static override getType() {
    return "composer-pasted-text";
  }

  static override clone(node: ComposerPastedTextNode) {
    return new ComposerPastedTextNode(node.__pastedLabel, node.__pastedLines, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerPastedTextNode) {
    return $createComposerPastedTextNode(serializedNode.pastedLabel, serializedNode.pastedLines);
  }

  constructor(label = "", lines = 0, key?: NodeKey) {
    super(`[pasted text ${label}]`, key);
    this.__pastedLabel = label;
    this.__pastedLines = lines;
  }

  override exportJSON(): SerializedComposerPastedTextNode {
    return {
      ...super.exportJSON(),
      pastedLabel: this.__pastedLabel,
      pastedLines: this.__pastedLines,
      type: "composer-pasted-text",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    return createPastedTextChipDom(this.__pastedLabel, this.__pastedLines);
  }

  override updateDOM(prevNode: ComposerPastedTextNode, dom: HTMLElement) {
    if (prevNode.__pastedLabel !== this.__pastedLabel || prevNode.__pastedLines !== this.__pastedLines) {
      updatePastedTextChipDom(dom, this.__pastedLabel, this.__pastedLines);
    }
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerPastedTextNode(label: string, lines: number) {
  return $applyNodeReplacement(new ComposerPastedTextNode(label, lines));
}

type ComposerInlineTokenNode = ComposerMentionNode | ComposerSlashCommandNode | ComposerSkillNode | ComposerPastedTextNode;

function setSelectionAfterNode(node: ComposerInlineTokenNode) {
  const parent = node.getParent();
  if (!parent || !$isElementNode(parent)) return;
  const selection = $createRangeSelection();
  const offset = node.getIndexWithinParent() + 1;
  selection.anchor.set(parent.getKey(), offset, "element");
  selection.focus.set(parent.getKey(), offset, "element");
  $setSelection(selection);
}

function setSelectionBeforeNode(node: ComposerInlineTokenNode) {
  const parent = node.getParent();
  if (!parent || !$isElementNode(parent)) return;
  const selection = $createRangeSelection();
  const offset = node.getIndexWithinParent();
  selection.anchor.set(parent.getKey(), offset, "element");
  selection.focus.set(parent.getKey(), offset, "element");
  $setSelection(selection);
}

function appendSegmentWithNewlines(
  paragraph: ReturnType<typeof $createParagraphNode>,
  segment: string,
) {
  // Preserve newlines in plain text segments. A single paragraph cannot
  // render "\n" as a line break in contenteditable, so we split on "\n"
  // and start a new paragraph per line. Return the paragraph the caller
  // should keep appending to (i.e. the last one we produced).
  if (!segment.includes("\n")) {
    paragraph.append($createTextNode(segment));
    return paragraph;
  }
  const lines = segment.split("\n");
  let current = paragraph;
  lines.forEach((line, index) => {
    if (index > 0) {
      const next = $createParagraphNode();
      current.insertAfter(next);
      current = next;
    }
    if (line.length > 0) {
      current.append($createTextNode(line));
    }
  });
  return current;
}

function setPrompt(
  value: string,
  mentions: Record<string, "agent" | "file">,
  pastedText?: Array<{ label: string; lines: number }>,
  skillDisplayNames?: Record<string, string>,
  skillChipIcons?: Record<string, SkillChipIconVisual>,
) {
  const root = $getRoot();
  root.clear();
  let paragraph = $createParagraphNode();
  root.append(paragraph);

  for (const segment of parseComposerPrompt(value, mentions, pastedText)) {
    switch (segment.type) {
      case "command": paragraph.append($createComposerSlashCommandNode(segment.name)); break;
      case "skill": {
        const visual = skillChipIcons?.[segment.name];
        paragraph.append(
          $createComposerSkillNode(
            segment.name,
            skillDisplayNames?.[segment.name],
            visual?.src,
            visual?.toneClassName,
          ),
        );
        break;
      }
      case "mention": paragraph.append($createComposerMentionNode(segment.name, segment.kind)); break;
      case "paste": paragraph.append($createComposerPastedTextNode(segment.name, segment.lines)); break;
      case "text": paragraph = appendSegmentWithNewlines(paragraph, segment.raw); break;
    }
  }
}

// Serialize the current editor state to the external draft string. Lexical's
// root.getTextContent() joins element children with "\n\n" (its "text content
// mode" for the root node), which causes single newlines typed/pasted by the
// user to round-trip as double newlines and quickly corrupts the draft. We
// walk root children ourselves and join with a single "\n" so every newline
// the user sees onscreen is preserved exactly in the stored draft.
function serializePromptFromRoot(): string {
  const root = $getRoot();
  return root
    .getChildren()
    .map((child) => child.getTextContent())
    .join("\n");
}

function SyncPlugin(props: {
  historyRevision?: number;
  value: string;
  mentions: Record<string, "agent" | "file">;
  pastedText?: Array<{ label: string; lines: number }>;
  skillDisplayNames?: Record<string, string>;
  skillChipIcons?: Record<string, SkillChipIconVisual>;
  disabled: boolean;
  inputLocked?: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const valueRef = useRef(props.value);
  const historyRevisionRef = useRef(props.historyRevision);
  const mentionsRef = useRef(props.mentions);
  const pastedTextRef = useRef(props.pastedText);
  const skillDisplayNamesRef = useRef(props.skillDisplayNames);

  const wasLockedRef = useRef(props.inputLocked);
  useEffect(() => {
    editor.setEditable(!props.disabled && !props.inputLocked);
  }, [editor, props.disabled, props.inputLocked]);

  useEffect(() => {
    const unlocking = wasLockedRef.current && !props.inputLocked && !props.disabled;
    wasLockedRef.current = props.inputLocked;
    const restoreInputFocus = () => {
      if (!unlocking) return;
      editor.getRootElement()?.focus();
      editor.focus();
    };
    const enhancementUpdate = historyRevisionRef.current !== props.historyRevision;
    historyRevisionRef.current = props.historyRevision;
    // 手工输入产生的普通文本与草稿相同，锁定时仍须补齐可删除的指令节点。
    const needsCommandChip = props.inputLocked === true && editor.getEditorState().read(
      () => !$getRoot().getAllTextNodes().some((node) => node instanceof ComposerSlashCommandNode),
    );
    // Reference-equality fast path: if none of the tracked values changed
    // their object identity, the editor state cannot have drifted — bail out
    // before the expensive read()/editor.update() cycle. This guards
    // against spurious editor.update() calls during workspace-switch where
    // parent re-renders recreate object props with identical content.
    if (!needsCommandChip && shouldSkipSyncPluginUpdate(
      {
        valueRef: valueRef.current,
        mentionsRef: mentionsRef.current,
        pastedTextRef: pastedTextRef.current,
        skillDisplayNamesRef: skillDisplayNamesRef.current,
      },
      {
        value: props.value,
        mentions: props.mentions,
        pastedText: props.pastedText,
        skillDisplayNames: props.skillDisplayNames,
      },
    )) {
      restoreInputFocus();
      return;
    }

    // When the external value is cleared (e.g. after sending a message),
    // always force-rebuild the editor to remove any stale chip nodes.
    //
    // NOTE: serializePromptFromRoot() calls $getRoot() which requires an
    // active editor state. Outside of editor.update()/editor.read() we
    // must wrap it in editor.getEditorState().read().
    const currentText = editor.getEditorState().read(() => serializePromptFromRoot());
    const forceRebuild = needsCommandChip || computeForceRebuild(props.value, currentText);
    if (!forceRebuild && shouldSkipSyncPluginUpdate(
      {
        valueRef: valueRef.current,
        mentionsRef: mentionsRef.current,
        pastedTextRef: pastedTextRef.current,
        skillDisplayNamesRef: skillDisplayNamesRef.current,
      },
      {
        value: props.value,
        mentions: props.mentions,
        pastedText: props.pastedText,
        skillDisplayNames: props.skillDisplayNames,
      },
    )) {
      restoreInputFocus();
      return;
    }
    valueRef.current = props.value;
    mentionsRef.current = props.mentions;
    pastedTextRef.current = props.pastedText;
    skillDisplayNamesRef.current = props.skillDisplayNames;
    // Check whether the editor already reflects the desired state BEFORE
    // entering editor.update(). Even a bail-out inside editor.update()
    // triggers Lexical's reconciliation cycle which can normalise the DOM
    // selection and reset the cursor (e.g. after a multi-line paste the
    // cursor jumps to position 0 instead of staying after the pasted
    // content). The read() above already gave us `currentText` — reuse it.
    if (!forceRebuild && currentText === props.value) {
      restoreInputFocus();
      return;
    }
    const skipSelection = enhancementUpdate && !editor.getRootElement()?.contains(document.activeElement);
    editor.update(() => {
      // Double-check inside the update in case another queued update
      // changed the state between the read above and this callback.
      if (!forceRebuild && serializePromptFromRoot() === props.value) return;
      setPrompt(props.value, props.mentions, props.pastedText, props.skillDisplayNames, props.skillChipIcons);
      // $getRoot().selectEnd() doesn't work when the last node is a
      // token (chip) — Lexical can't position a cursor inside a token,
      // so the selection collapses to position 0. Use element-level
      // selection instead: place the cursor *after* the last child of
      // the last paragraph.
      const lastParagraph = $getRoot().getLastChild();
      if ($isElementNode(lastParagraph)) {
        const childCount = lastParagraph.getChildrenSize();
        lastParagraph.select(childCount, childCount);
      } else {
        $getRoot().selectEnd();
      }
    }, {
      ...(enhancementUpdate ? {
        discrete: true,
        tag: skipSelection ? [HISTORY_PUSH_TAG, SKIP_DOM_SELECTION_TAG] : HISTORY_PUSH_TAG,
      } : {}),
      // 先让旧标签退出 DOM，再回焦，避免浏览器因移除当前选中节点而丢失焦点。
      onUpdate: unlocking ? restoreInputFocus : undefined,
    });
  }, [editor, props.disabled, props.historyRevision, props.inputLocked, props.mentions, props.pastedText, props.skillDisplayNames, props.value]);

  return null;
}

// 技能列表异步就绪后，把已有技能胶囊的标签刷新为展示名（草稿值不变，只更新节点元数据）。
function SkillChipLabelPlugin(props: {
  skillDisplayNames?: Record<string, string>;
  skillChipIcons?: Record<string, SkillChipIconVisual>;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    // Read first and avoid entering editor.update() when only the map reference
    // changed. A no-op update can still reconcile the DOM and lose the active
    // caret/composition around the non-editable skill token.
    const currentLabels = editor.getEditorState().read(() => {
      const labels: Array<{ skillName: string; displayName?: string; iconSrc?: string; iconTone?: string }> = [];
      for (const paragraph of $getRoot().getChildren()) {
        if (!$isElementNode(paragraph)) continue;
        for (const child of paragraph.getChildren()) {
          if (!(child instanceof ComposerSkillNode)) continue;
          labels.push({
            skillName: child.__skillName,
            displayName: child.__displayName,
            iconSrc: child.__iconSrc,
            iconTone: child.__iconTone,
          });
        }
      }
      return labels;
    });
    if (!shouldUpdateSkillChipLabels(currentLabels, props.skillDisplayNames, props.skillChipIcons)) return;

    editor.update(() => {
      for (const paragraph of $getRoot().getChildren()) {
        if (!$isElementNode(paragraph)) continue;
        for (const child of paragraph.getChildren()) {
          if (!(child instanceof ComposerSkillNode)) continue;
          const writable = child.getWritable();
          const displayName = props.skillDisplayNames?.[child.__skillName];
          const visual = props.skillChipIcons?.[child.__skillName];
          if (writable.__displayName !== displayName) writable.__displayName = displayName;
          if (writable.__iconSrc !== visual?.src) writable.__iconSrc = visual?.src;
          if (writable.__iconTone !== visual?.toneClassName) writable.__iconTone = visual?.toneClassName;
        }
      }
    });
  }, [editor, props.skillChipIcons, props.skillDisplayNames]);

  return null;
}

function SubmitPlugin(props: {
  onSubmit: () => void | Promise<void>;
  disabled: boolean;
  sendMessageShortcut: SendMessageShortcut;
}) {
  const [editor] = useLexicalComposerContext();
  const onSubmitRef = useRef(props.onSubmit);

  useEffect(() => {
    onSubmitRef.current = props.onSubmit;
  }, [props.onSubmit]);

  useEffect(() => {
    return editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event: KeyboardEvent | null) => {
        if (props.disabled) return false;
        // IME composition guard: three signals keep this reliable across
        // Chrome, Safari, and WebKit. While IME is mid-character, Enter
        // must always fall through to the editor so the composition can
        // commit.
        if (event?.isComposing === true || event?.keyCode === 229) return false;
        // Shift+Enter inserts a newline — let the editor handle it.
        if (event?.shiftKey) return false;
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return false;
        const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
        const mod = isMac ? event?.metaKey : event?.ctrlKey;
        if (props.sendMessageShortcut === "mod-enter" && !mod) return false;
        event?.preventDefault();
        void onSubmitRef.current();
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor, props.disabled, props.sendMessageShortcut]);

  return null;
}

const PASTE_CHIP_LINE_THRESHOLD = 3;
const PASTE_CHIP_CHAR_THRESHOLD = 200;

function PasteChipPlugin(props: { onPasteText?: (text: string) => void }) {
  const [editor] = useLexicalComposerContext();
  const onPasteTextRef = useRef(props.onPasteText);

  useEffect(() => {
    onPasteTextRef.current = props.onPasteText;
  }, [props.onPasteText]);

  useEffect(() => {
    return editor.registerCommand(
      PASTE_COMMAND,
      (event: ClipboardEvent) => {
        if (!onPasteTextRef.current) return false;
        // Only handle plain-text pastes; files are handled in the React onPaste.
        const files = event.clipboardData?.files;
        if (files && files.length > 0) return false;
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!text.trim()) return false;
        const lineCount = text.split(/\r?\n/).length;
        if (lineCount < PASTE_CHIP_LINE_THRESHOLD && text.length < PASTE_CHIP_CHAR_THRESHOLD) {
          return false;
        }
        // Collapse into a paste chip.
        event.preventDefault();
        onPasteTextRef.current(text);
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    );
  }, [editor]);

  return null;
}

function MentionChipNavigationPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const unregisterBackspace = editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        // --- Slash command chip: atomic delete ---
        // When cursor is in the text node right after a slash chip,
        // remove the chip (and any trailing whitespace text) in one action.
        if ($isTextNode(anchorNode)) {
          const previous = anchorNode.getPreviousSibling();
          if (previous instanceof ComposerSlashCommandNode) {
            // At offset 0: cursor is right after the chip -> remove chip
            // At offset > 0 but text is only whitespace: also remove chip
            const textBefore = anchorNode.getTextContent().slice(0, selection.anchor.offset);
            if (selection.anchor.offset === 0 || textBefore.trim() === "") {
              previous.remove();
              // Also remove the whitespace-only prefix
              if (selection.anchor.offset > 0) {
                const remaining = anchorNode.getTextContent().slice(selection.anchor.offset);
                if (remaining) {
                  anchorNode.setTextContent(remaining);
                  const sel = $createRangeSelection();
                  sel.anchor.set(anchorNode.getKey(), 0, "text");
                  sel.focus.set(anchorNode.getKey(), 0, "text");
                  $setSelection(sel);
                } else {
                  anchorNode.remove();
                }
              }
              return true;
            }
          }
        }

        // --- Mention / pasted-text chips: atomic delete (same as before) ---
        if ($isTextNode(anchorNode) && selection.anchor.offset === 0) {
          const previous = anchorNode.getPreviousSibling();
          if (previous instanceof ComposerMentionNode || previous instanceof ComposerSkillNode || previous instanceof ComposerPastedTextNode) {
            previous.remove();
            return true;
          }
        }

        if ($isElementNode(anchorNode)) {
          const previous = anchorNode.getChildAtIndex(selection.anchor.offset - 1);
          if (previous instanceof ComposerSlashCommandNode || previous instanceof ComposerMentionNode || previous instanceof ComposerSkillNode || previous instanceof ComposerPastedTextNode) {
            previous.remove();
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const unregisterLeft = editor.registerCommand(
      KEY_ARROW_LEFT_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        if ($isTextNode(anchorNode) && selection.anchor.offset === 0) {
          const previous = anchorNode.getPreviousSibling();
          if (previous instanceof ComposerMentionNode || previous instanceof ComposerSlashCommandNode || previous instanceof ComposerSkillNode || previous instanceof ComposerPastedTextNode) {
            setSelectionBeforeNode(previous);
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const unregisterRight = editor.registerCommand(
      KEY_ARROW_RIGHT_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        if (anchorNode instanceof ComposerMentionNode || anchorNode instanceof ComposerSlashCommandNode || anchorNode instanceof ComposerSkillNode || anchorNode instanceof ComposerPastedTextNode) {
          setSelectionAfterNode(anchorNode);
          return true;
        }

        if ($isElementNode(anchorNode)) {
          const current = anchorNode.getChildAtIndex(selection.anchor.offset);
          if (current instanceof ComposerMentionNode || current instanceof ComposerSlashCommandNode || current instanceof ComposerSkillNode || current instanceof ComposerPastedTextNode) {
            setSelectionAfterNode(current);
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    return () => {
      unregisterBackspace();
      unregisterLeft();
      unregisterRight();
    };
  }, [editor]);

  return null;
}

export function LexicalPromptEditor(props: EditorProps) {
  const commandHintId = useId();
  const valueRef = useRef(props.value);
  const onChangeRef = useRef(props.onChange);

  useEffect(() => {
    valueRef.current = props.value;
  }, [props.value]);

  useEffect(() => {
    onChangeRef.current = props.onChange;
  }, [props.onChange]);

  const initialConfig = useMemo(
    () => ({
      namespace: "openwork-react-session-composer",
      onError(error: Error) {
        throw error;
      },
        editable: !props.disabled && !props.inputLocked,
        nodes: [ComposerMentionNode, ComposerSlashCommandNode, ComposerSkillNode, ComposerPastedTextNode],
        editorState: () => {
          setPrompt(props.value, props.mentions, props.pastedText, props.skillDisplayNames, props.skillChipIcons);
        },
      }),
    [],
  );

  const syncPromptFromEditorState = useCallback(
    (state: Parameters<NonNullable<React.ComponentProps<typeof OnChangePlugin>["onChange"]>>[0]) => {
      state.read(() => {
        const next = serializePromptFromRoot();
        if (next === valueRef.current) return;
        valueRef.current = next;
        onChangeRef.current(next);
      });
    },
    [],
  );

  const handleChipButtonPointer = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const expand = target.closest("button[data-pasted-expand-label]");
    if (expand instanceof HTMLButtonElement && expand.dataset.pastedExpandLabel) {
      event.preventDefault();
      event.stopPropagation();
      props.onExpandPastedText?.(expand.dataset.pastedExpandLabel);
      return;
    }
    const remove = target.closest("button[data-mention-remove]");
    if (remove instanceof HTMLButtonElement && remove.dataset.mentionRemove) {
      event.preventDefault();
      event.stopPropagation();
      props.onRemoveMention?.(remove.dataset.mentionRemove);
      return;
    }
    const commandRemove = target.closest("button[data-command-remove]");
    if (commandRemove) {
      event.preventDefault();
      event.stopPropagation();
      if (!props.disabled) props.onRemoveCommand?.();
      return;
    }
    const skillRemove = target.closest("button[data-skill-remove]");
    if (skillRemove instanceof HTMLButtonElement && skillRemove.dataset.skillRemove) {
      event.preventDefault();
      event.stopPropagation();
      props.onRemoveSkill?.(skillRemove.dataset.skillRemove);
      return;
    }
    // 文件引用胶囊主体：单击即预览。必须放在 × 分支之后——× 按钮嵌在胶囊内部，
    // 先命中的一定是移除；此处也不 preventDefault，保留 Lexical 的光标落位行为。
    const chip = target.closest("[data-mention-chip]");
    if (chip instanceof HTMLElement && chip.dataset.mentionChip) {
      props.onOpenMention?.(chip.dataset.mentionChip);
    }
  }, [props.disabled, props.onExpandPastedText, props.onOpenMention, props.onRemoveMention, props.onRemoveSkill, props.onRemoveCommand]);

  const handleChipButtonMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      !target.closest("button[data-pasted-expand-label]") &&
      !target.closest("button[data-mention-remove]") &&
      !target.closest("button[data-skill-remove]") &&
      !target.closest("button[data-command-remove]")
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return (
    <LexicalComposer initialConfig={initialConfig}>
      {/*
        Tight start, bounded growth:
        - min-h holds the editor to a single-line look until the user starts typing.
        - max-h caps the composer — long pastes / multi-paragraph drafts scroll
          inside the editor instead of pushing the transcript out of view.
      */}
      <div
        className="group/command-editor relative"
        onClickCapture={handleChipButtonPointer}
        onMouseDownCapture={handleChipButtonMouseDown}
        onPasteCapture={(event) => { if (props.inputLocked) { event.preventDefault(); event.stopPropagation(); } }}
        onDropCapture={(event) => { if (props.inputLocked) { event.preventDefault(); event.stopPropagation(); } }}
      >
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              className="min-h-[80px] max-h-[280px] w-full resize-none overflow-y-auto bg-transparent text-[15px] leading-6 text-dls-text outline-none placeholder:text-dls-secondary [&_p]:min-h-[1.5rem] [&_p]:m-0"
              aria-readonly={props.inputLocked || undefined}
              aria-describedby={props.inputLocked ? commandHintId : undefined}
              tabIndex={props.inputLocked ? 0 : undefined}
              onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
                if (!props.inputLocked || props.disabled || event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.target instanceof Element && event.target.closest("button")) return;
                if (event.key === "Backspace" || event.key === "Delete") {
                  event.preventDefault();
                  props.onRemoveCommand?.();
                } else if (event.key === "Enter" && !event.shiftKey) {
                  const mod = /Mac/i.test(navigator.platform) ? event.metaKey : event.ctrlKey;
                  if (props.sendMessageShortcut === "mod-enter" && !mod) return;
                  event.preventDefault();
                  event.stopPropagation();
                  void props.onSubmit();
                }
              }}
              aria-placeholder={props.placeholder}
              placeholder={<span />}
              onPaste={props.onPaste}
              onDrop={props.onDrop}
              onDragOver={props.onDragOver}
              onDragLeave={props.onDragLeave}
            />
          }
          placeholder={
            <div className="pointer-events-none absolute left-0 top-0 text-[15px] leading-6 text-dls-secondary/70">
              {props.placeholder}
            </div>
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
        {props.inputLocked && (
          <div
            id={commandHintId}
            role="tooltip"
            className="pointer-events-none invisible absolute left-1/2 top-[11px] z-10 w-max max-w-full -translate-x-1/2 rounded-lg bg-[var(--mw-command-hint-bg)] px-6 py-3.5 text-center text-sm leading-[22px] text-[var(--mw-command-hint-fg)] group-hover/command-editor:visible"
          >
            {t("composer.command_no_text")}
          </div>
        )}
        <OnChangePlugin onChange={syncPromptFromEditorState} />
        <HistoryPlugin />
        <SyncPlugin historyRevision={props.historyRevision} value={props.value} mentions={props.mentions} pastedText={props.pastedText} skillDisplayNames={props.skillDisplayNames} skillChipIcons={props.skillChipIcons} disabled={props.disabled} inputLocked={props.inputLocked} />
        <SkillChipLabelPlugin skillDisplayNames={props.skillDisplayNames} skillChipIcons={props.skillChipIcons} />
        <SubmitPlugin
          onSubmit={props.onSubmit}
          disabled={props.disabled}
          sendMessageShortcut={props.sendMessageShortcut ?? "enter"}
        />
        {props.inputLocked ? null : <PasteChipPlugin onPasteText={props.onPasteText} />}
        <MentionChipNavigationPlugin />
      </div>
    </LexicalComposer>
  );
}
