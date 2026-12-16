import type { AgentTone } from "@/react-app/kernel/local-provider";

const TONE_PROMPTS: Record<AgentTone, string> = {
  concise: "表达风格：简洁高效，先给结论，再补充必要依据，避免冗长铺垫。",
  rigorous: "表达风格：严谨详尽，说明推理步骤与依据，适合技术与合规类任务。",
  friendly: "表达风格：亲和友好，语气自然，兼顾专业性与可读性。",
};

export function buildPersonalizationSystemPrompt(options: {
  agentTone: AgentTone;
  customInstruction: string;
  /** When set, append the Trading Agent Team multi-stock concurrency cap. Only
   *  passed when that team is the active agent, so other sessions stay clean. */
  tradingConcurrencyCap?: number;
}): string {
  const parts = [TONE_PROMPTS[options.agentTone]];
  const instruction = options.customInstruction.trim();
  if (instruction) {
    parts.push(`用户长期偏好：\n${instruction}`);
  }
  if (typeof options.tradingConcurrencyCap === "number") {
    const cap = Math.max(1, Math.floor(options.tradingConcurrencyCap));
    parts.push(`交易分析团队多股分析并发上限：同一时刻最多并行分析 ${cap} 只股票，超出的排队处理（避免触发后端限流）。`);
  }
  return parts.join("\n\n");
}
