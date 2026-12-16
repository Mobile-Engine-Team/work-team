/** 输入框里可被工具开关使用的工具状态（来自注册表投影）。 */
export type ComposerToolState = {
  id: string;
  connected: boolean;
};

/**
 * 系统投影的唯一事实源：工具/知识库选择、种子标记、工具栏绿点。
 *
 * 这里的每个字段都是「服务端或注册表事实在输入框上的投影」，**不携带任何版本号**：
 * 投影刷新既不代表用户编辑，也不能让在途提交失效。用户手动勾选也写入这里——它表达
 * 的是「本次输入要用哪些能力」，不是输入内容版本。
 */
export type ComposerProjectionFields = {
  selectedToolIds: string[];
  /** 当前会话是否有「已连接且已开启」的工具（工具栏绿点）。 */
  hasLinkedTools: boolean;
  /** 当前会话选中的知识库 id 集合（多选）。 */
  selectedKnowledgeBaseIds: string[];
  /** 是否已完成首次「工具选择」种子（首启默认全不选 / 手动调整 / 从草稿 scope 转移）。 */
  seeded: boolean;
};

export function emptyProjectionFields(): ComposerProjectionFields {
  return { selectedToolIds: [], hasLinkedTools: false, selectedKnowledgeBaseIds: [], seeded: false };
}
