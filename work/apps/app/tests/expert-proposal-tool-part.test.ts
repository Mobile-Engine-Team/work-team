import { describe, expect, test } from "bun:test";
import type { DynamicToolUIPart } from "ai";

import {
  EXPERT_PROPOSE_CHANGE_TOOL_NAME,
  expertProposalReceiptFromToolPart,
  isExpertProposeChangeToolPart,
  type ExpertProposeChangeToolPart,
} from "../src/lib/build-in-tools";

/**
 * 确认卡完全由 transcript 派生：待确认与否按 proposalId 从主进程读回，卡片位置就是
 * 那次工具调用。这里锁住派生的入口 —— 工具名匹配与回执解析。
 *
 * 历史教训：上一版用「正则从助手文本里抠 <mobilework-expert-proposal> 围栏」拿提案，
 * 模型多写一个字就解析失败，且失败只表现为「助手不干活」。工具调用的结构化输出没有
 * 这个问题，但输出仍是模型侧回传的内容，解析必须只认严格形状。
 */
function proposalPart(output: unknown): ExpertProposeChangeToolPart {
  return {
    type: "dynamic-tool",
    toolName: EXPERT_PROPOSE_CHANGE_TOOL_NAME,
    toolCallId: "call_1",
    state: "output-available",
    input: { expected_revision: "rev-1" },
    output,
  };
}

const successOutput = {
  ok: true,
  proposalId: "prop_1",
  expert: { slug: "contract-review", name: "合同审查专家" },
  summary: "expert.json 字段：agent",
};

describe("专家提案工具卡的派生", () => {
  test("只认这个工具名", () => {
    expect(isExpertProposeChangeToolPart(proposalPart(JSON.stringify(successOutput)))).toBe(true);
    const readSource: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName: "mobilework_expert_read_source",
      toolCallId: "call_2",
      state: "output-available",
      input: {},
      output: "{}",
    };
    expect(isExpertProposeChangeToolPart(readSource)).toBe(false);
  });

  test("解析成功回执，带出专家名与机器生成的摘要", () => {
    expect(expertProposalReceiptFromToolPart(proposalPart(JSON.stringify(successOutput)))).toEqual({
      proposalId: "prop_1",
      expertName: "合同审查专家",
      summary: "expert.json 字段：agent",
    });
  });

  test("对象形态的 output 同样接受（引擎序列化形式变化时不至于整体失灵）", () => {
    const receipt = expertProposalReceiptFromToolPart(proposalPart({
      ok: true,
      proposalId: "prop_2",
      expert: { name: "研究专家" },
      summary: "文本资源",
    }));
    expect(receipt?.proposalId).toBe("prop_2");
    expect(receipt?.expertName).toBe("研究专家");
  });

  test("失败的提案调用不出确认卡", () => {
    expect(expertProposalReceiptFromToolPart(proposalPart(
      JSON.stringify({ ok: false, errorCode: "revision-conflict", error: "源包已变化" }),
    ))).toBeNull();
  });

  test("尚未返回、非 JSON、缺 proposalId 一律不出卡", () => {
    const pending: ExpertProposeChangeToolPart = {
      type: "dynamic-tool",
      toolName: EXPERT_PROPOSE_CHANGE_TOOL_NAME,
      toolCallId: "call_3",
      state: "input-available",
      input: { expected_revision: "rev-1" },
    };
    expect(expertProposalReceiptFromToolPart(pending)).toBeNull();
    expect(expertProposalReceiptFromToolPart(proposalPart("好的，我已经把提案提交了"))).toBeNull();
    expect(expertProposalReceiptFromToolPart(proposalPart(
      JSON.stringify({ ok: true, summary: "改了点东西" }),
    ))).toBeNull();
    expect(expertProposalReceiptFromToolPart(proposalPart(
      JSON.stringify([{ ok: true, proposalId: "prop_3" }]),
    ))).toBeNull();
  });
});
