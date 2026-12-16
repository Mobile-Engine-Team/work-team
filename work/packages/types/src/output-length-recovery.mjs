/** Application disposition; the provider's finish reason is never rewritten. */
export const MAX_OUTPUT_LENGTH_CONTINUATIONS = 3;
export const OUTPUT_LENGTH_CONTINUATION_TEXT = "上一段回复因输出长度上限中断。请从已保存的进度继续完成原任务，不要重复已生成的内容和已成功的操作。被截断的工具调用请使用更小的参数重新发起，不要拼接或执行未完成的 JSON。大文件先写短片段，再分次编辑追加；纯文本从中断处继续。直接继续，不要开场白。";

export function outputLengthRecovery(info) {
  if (!info || typeof info !== "object") return undefined;
  const value = info.outputLengthRecovery;
  return value && typeof value === "object" && ["pending", "continued", "failed", "cancelled"].includes(value.state)
    ? value : undefined;
}

export function isRecoveringOutputLength(info) {
  const state = outputLengthRecovery(info)?.state;
  return state === "pending" || state === "continued" || state === "cancelled";
}

export function isOutputLengthFailure(info) {
  return info?.role === "assistant" && info.summary !== true && info.finish === "length"
    && !isRecoveringOutputLength(info);
}

export function isOutputLengthContinuation(info) {
  return info?.role === "user" && info.outputLengthContinuation === true;
}
