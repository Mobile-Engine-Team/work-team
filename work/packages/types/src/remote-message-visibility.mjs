/**
 * 远控可渲染 part 的唯一白名单。投影与 DB 分页共同消费这份声明；仅 text 的
 * synthetic/ignored 严格布尔 true 隐藏，reasoning/file/tool/agent 保留。
 */
export const REMOTE_PART_VISIBILITY = Object.freeze([
  Object.freeze({ type: "text", hiddenWhenTrue: Object.freeze(["synthetic", "ignored"]) }),
  Object.freeze({ type: "reasoning", hiddenWhenTrue: Object.freeze([]) }),
  Object.freeze({ type: "tool", hiddenWhenTrue: Object.freeze([]) }),
  Object.freeze({ type: "file", hiddenWhenTrue: Object.freeze([]) }),
  Object.freeze({ type: "agent", hiddenWhenTrue: Object.freeze([]) }),
]);

/** @param {unknown} part @returns {boolean} */
export function isVisibleRemoteMessagePart(part) {
  if (part === null || typeof part !== "object" || Array.isArray(part)) return false;
  const rule = REMOTE_PART_VISIBILITY.find((candidate) => candidate.type === part.type);
  return rule !== undefined && rule.hiddenWhenTrue.every((key) => part[key] !== true);
}
