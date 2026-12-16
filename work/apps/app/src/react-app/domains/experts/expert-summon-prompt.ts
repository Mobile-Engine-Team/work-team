/**
 * 召唤预填提示语的唯一取值口径（SSOT）——三个召唤入口共用：
 * - 「我的专家」卡片「立即使用」与详情弹窗（my-experts-page）
 * - 专家市场卡片/详情弹窗的「召唤」（tabs-experts 的 finishSummonExpert/finishSummonTeam）
 *
 * 预填目标是 /session 新任务输入框（invariants/experts.md EXP-6：召唤 = 选中并
 * 预填示例提示词）。三级回退保证输入框永不为空：
 * 1. 入口显式 prompt（详情点击示例的召唤）> 包 preset 的 defaultPrompt
 *    （个人包 expert.json default_prompt / 资产列表 record.prompt）；
 * 2. 都为空 → 与详情弹窗同源的首个示例 expertSummonExamples：专家且带 assetId
 *    时拉一次资产详情取接口 expertPrompts；专家团与无资产条目只看本地
 *    quickPrompts（详情弹窗同样不读团队接口示例）；
 * 3. 示例恒非空（promptExamplesFor 含「帮我用…处理这个任务」兜底句）。
 *
 * 个人专家团常见 expert.json 只有 quick_prompts 没有 default_prompt——没有第 2 级
 * 就会复现「详情有示例、卡片召唤空白」。
 */

import { getAssetDetail, type AssetDetailData } from "../shared/assets-api";

/** preset 侧参与预填取值的字段（PresetExpert / PresetTeam 结构兼容）。 */
type SummonPresetSource = { defaultPrompt?: string; quickPrompts?: string[] };

function promptExamplesFor(prompts: string[] | undefined, title: string): string[] {
  const examples = (Array.isArray(prompts) ? prompts : [])
    .map((prompt) => (typeof prompt === "string" ? prompt.trim() : ""))
    .filter(Boolean)
    .slice(0, 3);
  return examples.length > 0 ? examples : [`帮我用${title}处理这个任务`];
}

/** 详情接口的专家示例问法（expertDetail）：数组形态直接用；对象形态取
 *  promptExamples / quickPrompts。详情弹窗示例区与召唤预填共用这一个解析点。 */
export function expertPromptsFromAssetDetail(
  data: AssetDetailData | null | undefined,
): string[] | undefined {
  if (!data) return undefined;
  if (Array.isArray(data.expertDetail)) return data.expertDetail;
  if (data.expertDetail && typeof data.expertDetail === "object") {
    const detail = data.expertDetail;
    const candidates = detail.promptExamples ?? detail.quickPrompts;
    if (Array.isArray(candidates)) return candidates;
  }
  return undefined;
}

/** 详情弹窗与卡片召唤共用的示例提示语取值（唯一口径）：
 *  专家 = 详情接口 expertPrompts 优先、回退 preset quickPrompts；专家团只看
 *  preset quickPrompts（与详情弹窗一致，不读接口示例）；都没有时回退通用兜底句。
 *  卡片召唤取首个示例作为 /session 预填，保证与详情点击示例的表现一致。 */
export function expertSummonExamples(args: {
  isTeam: boolean;
  apiExpertPrompts?: string[];
  preset: SummonPresetSource;
  title: string;
}): string[] {
  const prompts = args.isTeam
    ? args.preset.quickPrompts
    : (args.apiExpertPrompts ?? args.preset.quickPrompts);
  return promptExamplesFor(prompts, args.title);
}

/** 召唤预填提示语前两级回退：入口显式 prompt（详情点击示例）优先，回退包 preset
 *  的 defaultPrompt；两者皆空返回 undefined，由 resolveSummonPrompt 接续示例兜底。 */
export function summonPromptFor(
  source: SummonPresetSource,
  prompt?: string,
): string | undefined {
  const resolved = prompt?.trim() || source.defaultPrompt?.trim();
  return resolved || undefined;
}

/** 静默拉资产详情（与详情弹窗同一 getAssetDetail 接口）取专家示例：无 assetId /
 *  请求失败一律 null，不打断召唤——示例随之降级到 preset quickPrompts / 兜底句，
 *  与详情弹窗离线表现一致。 */
async function loadAssetExpertPrompts(
  assetId: string | null | undefined,
): Promise<string[] | null> {
  const normalized = assetId?.trim();
  if (!normalized) return null;
  try {
    const response = await getAssetDetail(normalized);
    return expertPromptsFromAssetDetail(response.data) ?? null;
  } catch {
    return null;
  }
}

/** 预填提示语三级回退（见文件头注释）。所有卡片/弹窗召唤入口统一走这里，
 *  不要各自拼 prompt——拼法不一致就会出现「有的入口有内容、有的空白」。 */
export async function resolveSummonPrompt(args: {
  source: SummonPresetSource;
  isTeam: boolean;
  title: string;
  assetId?: string | null;
  prompt?: string;
}): Promise<string | undefined> {
  const presetPrompt = summonPromptFor(args.source, args.prompt);
  if (presetPrompt) return presetPrompt;
  const apiExpertPrompts = args.isTeam ? null : await loadAssetExpertPrompts(args.assetId);
  const examples = expertSummonExamples({
    isTeam: args.isTeam,
    apiExpertPrompts: apiExpertPrompts ?? undefined,
    preset: args.source,
    title: args.title,
  });
  return examples[0];
}
