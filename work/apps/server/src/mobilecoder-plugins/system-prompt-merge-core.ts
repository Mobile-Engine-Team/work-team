/**
 * 链尾 system prompt 合成的纯逻辑（mobilework-system-prompt-merge 插件的全部行为）。
 *
 * 输入：插件链跑完后的 `output.system`（e[0] = 引擎合成段，其后是各插件投递的段）
 * 与登记表里各段的层（见 `system-prompt-sections.ts`）。
 * 输出：至多 1 条 system，段序为
 *
 *   e[0] → static → VenusGuard general → dynamic（已登记）→ dynamic（未登记）→ semi → control
 *
 * 规则要点：
 *
 * - **段文本一个字节都不改**；连接符 `"\n"` 与引擎拼 e[0] / 兜底合并 `e[1..]` 一致。
 * - 同层保持投递先后（= 插件注册序），排序稳定。
 * - **尾段顺序**：`semi`（半静态：技能策略、专家指令、压缩轮语言约束）紧跟 `control`（尾锚）落在请求
 *   末尾，recency 更强；逐轮可变的 `dynamic` 与未登记段排在静态之后、半静态之前。
 * - **未登记层的段按 dynamic 尾处理**：未知来源一律当易变内容，绝不进入前缀区；链尾插件
 *   据此记告警，测试断言"未登记段集合 == 白名单 {VenusGuard 段}"。
 * - VenusGuard 两种形态（见 `venusguard-system-sections.ts`）：
 *   `general` 的内层文本放在**静态层末尾**（厂商要求），`withhold` 命中即**只留它的内层
 *   文本**、丢弃本步其余所有块（marker 形态下它不再自己清空数组）。
 *
 * @module
 */

import {
  classifyVenusguardSection,
  type VenusguardSection,
} from "./venusguard-system-sections.js";
import type { SystemPromptLayer, SystemPromptSection } from "./system-prompt-sections.js";

/** 段间连接符：与引擎 `LLMRequestPrep.prepare` 的 `join("\n")` 保持一致。 */
export const SYSTEM_PROMPT_MERGE_SEPARATOR = "\n";

export type ComposedSystemPrompt = {
  /** 合成后的 system：正常步 1 条；接管步 1 条（内层为空时 0 条）；输入为空时 0 条。 */
  system: string[];
  /** 本步是否命中 VenusGuard 接管（withhold）。 */
  withheld: boolean;
  /** 接管步里被丢弃的段数（正常步恒为 0）。 */
  droppedSections: number;
  /** 未登记层、被按 dynamic 尾处理的段（不含 e[0] 与 VenusGuard 段）。 */
  unregistered: string[];
};

/**
 * 合成 system prompt。
 *
 * 未登记段的判定是"数组里有、登记表里没有（按文本顺序配对）"——以数组实际内容为准，
 * 因此即使某个插件把数组清空或整体替换，也不会出现登记表与数组错位。
 */
export function composeSystemPrompt(
  system: readonly string[],
  sections: readonly SystemPromptSection[],
): ComposedSystemPrompt {
  if (system.length === 0) {
    return { system: [], withheld: false, droppedSections: 0, unregistered: [] };
  }

  // VenusGuard 段先整体识别一次（两种形态都按厂商契约处理）。
  const vendorByIndex = new Map<number, VenusguardSection>();
  for (const [index, text] of system.entries()) {
    const section = classifyVenusguardSection(text);
    if (section) vendorByIndex.set(index, section);
  }

  // 接管步：marker 形态下它只 push 一个 withhold 外壳（不清空），direct 形态下先清空再 push，
  // 两种都只保留内层文本、丢弃其余所有块。
  for (const section of vendorByIndex.values()) {
    if (section.kind !== "withhold") continue;
    return {
      system: section.text ? [section.text] : [],
      withheld: true,
      droppedSections: system.length - 1,
      unregistered: [],
    };
  }

  const pending = [...sections];
  const head: string[] = [];
  /** VenusGuard general 的内层文本：厂商要求放在静态层末尾。 */
  const vendorStatic: string[] = [];
  const layered: Record<SystemPromptLayer, string[]> = {
    static: [],
    semi: [],
    dynamic: [],
    control: [],
  };
  const unregistered: string[] = [];

  for (const [index, text] of system.entries()) {
    const vendor = vendorByIndex.get(index);
    if (vendor) {
      // 只可能是 general（withhold 已在上面返回）。
      vendorStatic.push(vendor.text);
      continue;
    }
    const declaredAt = pending.findIndex((section) => section.text === text);
    if (declaredAt >= 0) {
      const declared = pending.splice(declaredAt, 1)[0];
      if (declared) layered[declared.layer].push(text);
      continue;
    }
    if (index === 0) {
      head.push(text);
      continue;
    }
    unregistered.push(text);
  }

  const ordered = [
    ...head,
    ...layered.static,
    ...vendorStatic,
    ...layered.dynamic,
    ...unregistered,
    ...layered.semi,
    ...layered.control,
  ];
  return {
    system: ordered.length > 0 ? [ordered.join(SYSTEM_PROMPT_MERGE_SEPARATOR)] : [],
    withheld: false,
    droppedSections: 0,
    unregistered,
  };
}
