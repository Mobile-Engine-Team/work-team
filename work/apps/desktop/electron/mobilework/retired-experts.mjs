// 仅隐藏已退役的内置录制专家入口，不删除用户保存的专家文件或历史数据。
export const RETIRED_EXPERT_IDS = Object.freeze([
  "cmjt-record-replay", "sop-recorder-skill-generator", "windows-sop-recorder-skill-generator",
]);

export function filterRetiredExperts(entries, hiddenExpertIds = RETIRED_EXPERT_IDS) {
  const hidden = new Set(hiddenExpertIds);
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const id = typeof entry?.slug === "string" ? entry.slug : entry?.id;
    return typeof id !== "string" || !hidden.has(id);
  });
}
