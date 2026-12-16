import type { SkillChipIconVisual } from "./skill-picker-dialog.presentation";

/**
 * SyncPlugin 引用相等性守卫 —— 纯函数。
 *
 * 当 SyncPlugin 的 useEffect 触发时，比较 ref 中保存的上一轮 props 引用
 * 与当前 props 引用是否完全一致。若一致，说明父组件重渲染仅重建了
 * 对象字面量（内容相同但引用不同），编辑器状态未发生漂移，可安全跳过
 * 昂贵的 read()/editor.update() 周期。
 *
 * 该纯函数从 SyncPlugin 组件中提取，便于单元测试和复用。
 */

export interface SyncPluginRefs {
  valueRef: string;
  mentionsRef: Record<string, "agent" | "file">;
  pastedTextRef?: Array<{ label: string; lines: number }>;
  skillDisplayNamesRef?: Record<string, string>;
}

export interface SyncPluginProps {
  value: string;
  mentions: Record<string, "agent" | "file">;
  pastedText?: Array<{ label: string; lines: number }>;
  skillDisplayNames?: Record<string, string>;
}

export interface SkillChipLabelSnapshot {
  skillName: string;
  displayName?: string;
  iconSrc?: string;
  iconTone?: string;
}

/**
 * 判断技能胶囊的实际展示名是否需要更新。
 *
 * skillDisplayNames 可能因为父组件或技能列表刷新而获得新引用，但内容未变。
 * 这种情况下不能进入 editor.update()，否则 Lexical 的无意义协调可能重置
 * 正在输入中的 DOM selection/IME composition。
 */
export function shouldUpdateSkillChipLabels(
  chips: readonly SkillChipLabelSnapshot[],
  skillDisplayNames?: Readonly<Record<string, string>>,
  skillChipIcons?: Readonly<Record<string, SkillChipIconVisual>>,
): boolean {
  return chips.some(
    (chip) =>
      chip.displayName !== skillDisplayNames?.[chip.skillName] ||
      chip.iconSrc !== skillChipIcons?.[chip.skillName]?.src ||
      chip.iconTone !== skillChipIcons?.[chip.skillName]?.toneClassName,
  );
}

/**
 * 如果所有跟踪值的引用与上一轮完全一致，返回 true（表示应该跳过同步更新）。
 *
 * 注意：此函数只做引用相等性比较，不涉及值的深比较。
 * 当 props 对象被重建但内容相同时（React 常见场景），引用会不同，
 * 但在这种情况下跳过更新是安全的——因为编辑器状态本身没有改变。
 */
export function shouldSkipSyncPluginUpdate(
  refs: SyncPluginRefs,
  props: SyncPluginProps,
): boolean {
  const valueSame = refs.valueRef === props.value;
  const mentionsSame = refs.mentionsRef === props.mentions;
  const pastedTextSame = refs.pastedTextRef === props.pastedText;
  const skillDisplayNamesSame = refs.skillDisplayNamesRef === props.skillDisplayNames;
  return valueSame && mentionsSame && pastedTextSame && skillDisplayNamesSame;
}

/**
 * 判断是否需要强制重建编辑器：外部 value 被清空（如发送消息后），
 * 但编辑器内仍有残留文本时，必须强制重建以清除过期的芯片节点。
 */
export function computeForceRebuild(
  newValue: string,
  currentText: string,
): boolean {
  return !newValue.trim() && currentText.trim() !== "";
}
