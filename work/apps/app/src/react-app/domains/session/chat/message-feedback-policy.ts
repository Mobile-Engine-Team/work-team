export type MessageReaction = "up" | "down" | null;

/**
 * 已点赞时再次点赞：保持点赞态，不取消、不重复上报。
 * （点踩仍可通过反馈弹窗覆盖为 down。）
 */
export function shouldSkipRepeatLike(reaction: MessageReaction): boolean {
  return reaction === "up";
}
