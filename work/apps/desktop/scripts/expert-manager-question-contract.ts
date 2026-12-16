import type {
  EventQuestionReplied,
  QuestionAnswer,
  QuestionInfo,
} from "@opencode-ai/sdk/v2/client";

import managerContract from "../resources/presets/skills/mobilework-expert-manager/scripts/manager-contract.json";

// 默认交付到对应版本的「我的专家」；只有版本无法解析时才询问版本。
// 此文件仅用于验证随包合同与 OpenCode question 类型的兼容性。
export const expertManagerChannelQuestion: QuestionInfo = {
  header: "MobileWork 版本",
  question: "无法确定目标版本，请选择要创建或修改专家的 MobileWork 版本。",
  multiple: false,
  custom: true,
  options: managerContract.requirementsDiscovery.creationTargetSelection.channelQuestion.choices.map(
    (channel) => ({ label: channel, description: `使用 MobileWork ${channel} 的我的专家目录。` }),
  ),
};

const selectedChannel: QuestionAnswer = ["dev"];

export const expertManagerQuestionReplyEvent: EventQuestionReplied = {
  id: "expert-manager-contract-event",
  type: "question.replied",
  properties: {
    sessionID: "expert-manager-contract-session",
    requestID: "expert-manager-contract-request",
    answers: [selectedChannel],
  },
};
