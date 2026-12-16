/**
 * 对话评价（点赞/点踩）批量上报。
 *
 * POST `/mw2yunxi/mobilework-collection/openapi/v1/unified/batch/conversation/evaluate`
 * 经 staff HTTP（桌面 `assets:fetch` 代理 + OIDC）。
 *
 * 请求体只传文档必传 / 调用方明确要求的字段：
 * - `appType`: `"MobileWork"`
 * - `evaluateParamList`
 */

import { StaffApiError, staffPost } from "@/react-app/domains/staff/staff-http";

/** 与接口文档 unsatisfiedCodeList 枚举一一对应（SSOT）。 */
export const UNSATISFIED_CODES = [
  "wrong_result",
  "misunderstood",
  "too_slow",
  "failed_midway",
  "wrong_tool",
  "need_rework",
  "other",
] as const;

export type UnsatisfiedCode = (typeof UNSATISFIED_CODES)[number];

export const UNSATISFIED_OTHER_CODE: UnsatisfiedCode = "other";

/** 1=点赞，2=点踩。 */
export type ConversationEvaluateType = 1 | 2;

export type ConversationEvaluateParam = {
  msgId: string;
  type: ConversationEvaluateType;
  /** type=2 必填；type=1 不传。多选原因放同一条。 */
  unsatisfiedCodeList?: UnsatisfiedCode[];
  operateTime: number;
  /** unsatisfiedCodeList 含 other 时必填；≤2000。 */
  remark?: string;
};

export type ConversationEvaluateRequest = {
  appType: "MobileWork";
  evaluateParamList: ConversationEvaluateParam[];
};

export type ConversationEvaluateResponse = {
  code: number;
};

const EVALUATE_PATH =
  "/mobilework-collection/openapi/v1/unified/batch/conversation/evaluate";

const EVALUATE_APP_TYPE = "MobileWork" as const;

const MSG_ID_MAX = 64;
const REMARK_MAX = 2000;

function clipMsgId(msgId: string): string {
  const trimmed = msgId.trim();
  return trimmed.length <= MSG_ID_MAX ? trimmed : trimmed.slice(0, MSG_ID_MAX);
}

function clipRemark(remark: string | undefined): string | undefined {
  if (remark === undefined) return undefined;
  const trimmed = remark.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= REMARK_MAX ? trimmed : trimmed.slice(0, REMARK_MAX);
}

/** 组装点赞参数（不含 unsatisfiedCodeList / remark）。 */
export function buildLikeParam(msgId: string, operateTime = Date.now()): ConversationEvaluateParam {
  return {
    msgId: clipMsgId(msgId),
    type: 1,
    operateTime,
  };
}

/**
 * 组装点踩参数：多选原因放进同一条的 unsatisfiedCodeList。
 * 选了 other 且有说明时带 remark；空说明不传。
 */
export function buildDislikeParams(input: {
  msgId: string;
  codes: readonly UnsatisfiedCode[];
  remark?: string;
  operateTime?: number;
}): ConversationEvaluateParam[] {
  if (input.codes.length === 0) return [];
  const operateTime = input.operateTime ?? Date.now();
  const remark = clipRemark(input.remark);
  const item: ConversationEvaluateParam = {
    msgId: clipMsgId(input.msgId),
    type: 2,
    unsatisfiedCodeList: [...input.codes],
    operateTime,
  };
  if (input.codes.includes(UNSATISFIED_OTHER_CODE) && remark) {
    item.remark = remark;
  }
  return [item];
}

function buildRequest(evaluateParamList: ConversationEvaluateParam[]): ConversationEvaluateRequest {
  return {
    appType: EVALUATE_APP_TYPE,
    evaluateParamList,
  };
}

/** 批量上报对话评价。成功返回信封；失败抛 {@link StaffApiError}。 */
export async function reportConversationEvaluate(
  evaluateParamList: ConversationEvaluateParam[],
): Promise<ConversationEvaluateResponse> {
  if (evaluateParamList.length === 0) {
    throw new StaffApiError("评价参数为空", 400, 400);
  }
  return staffPost<ConversationEvaluateResponse>(EVALUATE_PATH, buildRequest(evaluateParamList));
}
