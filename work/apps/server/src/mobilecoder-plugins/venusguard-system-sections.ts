/**
 * VenusGuard（第三方插件包）投递的 system 段的识别与拆壳。
 *
 * 1.0.4 起厂商引入"写入形态"配置（`venusguard.json` 的 `systemPrompt.mode`，见其
 * `src/core/deploy-config.ts` 与 `src/server/hooks.ts` 的 `wrapMarker`）：
 *
 * - `marker`（厂商默认）：文本包一层 `<venusguard-general>…</venusguard-general>` 或
 *   `<venusguard-withhold>…</venusguard-withhold>`，把**剥壳、定位、合并**交给宿主链尾的
 *   合并插件；`withhold` 轮**不再自己清空数组**（清空会让引擎 `e.length > 2 && e[0] === o`
 *   的兜底合并前提不成立）。
 * - `direct`：历史形态，直接投原文，`withhold` 轮自己 `output.system.length = 0`。
 * - `off`：一个字都不写（应急档）。
 *
 * 宿主侧义务（厂商注释明示，对应该厂商交付文档 §5–§6，文档不在本仓）：
 *
 * - `general`：把内层文本放进**静态层的末尾**；
 * - `withhold`：**丢掉其余所有块**，只留内层文本。
 *
 * 两种形态都认：marker 是厂商默认，direct 仍可能被部署级 `venusguard.json` 切回。外壳里
 * 带着完整内容正是为了让"宿主没接住"退化成"多一对无害标签"而不是"安全约束整段消失"。
 *
 * @module
 */

/** 正常轮注入的安全策略输出规则段（`direct` 形态的段首标记）。 */
export const VENUSGUARD_POLICY_PREFIX = "<security_policy_output_rules>";

/** 接管步（withhold）的占位提示词开头（`direct` 形态）。 */
export const VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX = "Do not call any tools. Do not think.";

/** marker 形态的两种外壳。 */
export const VENUSGUARD_MARKER_KINDS = ["general", "withhold"] as const;

export type VenusguardMarkerKind = (typeof VENUSGUARD_MARKER_KINDS)[number];

export type VenusguardSection = {
  /**
   * `general`：静态层末尾的策略段；`withhold`：接管步提示（只留它，其余全丢）。
   * 两者都沿用厂商外壳的命名。
   */
  kind: VenusguardMarkerKind;
  /** 剥壳后的内层文本（direct 形态即原文）。 */
  text: string;
};

/** 剥一层 `<venusguard-${kind}>…</venusguard-${kind}>`；不是该外壳时返回 null。 */
function unwrapMarker(raw: string, kind: VenusguardMarkerKind): string | null {
  const open = `<venusguard-${kind}>`;
  const close = `</venusguard-${kind}>`;
  if (!raw.startsWith(open) || !raw.endsWith(close)) return null;
  let inner = raw.slice(open.length, raw.length - close.length);
  // wrapMarker 的写法是 `<open>\n${text}\n<close>`，剥掉外壳自带的那两个换行。
  if (inner.startsWith("\n")) inner = inner.slice(1);
  if (inner.endsWith("\n")) inner = inner.slice(0, -1);
  return inner;
}

/**
 * 识别该段是否为 VenusGuard 投递的段；不是则返回 null。
 *
 * marker 形态优先（外壳完整时内层原样取出），否则按 direct 形态的两种文案识别。
 */
export function classifyVenusguardSection(raw: string): VenusguardSection | null {
  for (const kind of VENUSGUARD_MARKER_KINDS) {
    const inner = unwrapMarker(raw, kind);
    if (inner !== null) return { kind, text: inner };
  }
  if (raw.startsWith(VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX)) {
    return { kind: "withhold", text: raw };
  }
  if (raw.startsWith(VENUSGUARD_POLICY_PREFIX)) {
    return { kind: "general", text: raw };
  }
  return null;
}
