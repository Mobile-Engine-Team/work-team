/**
 * 知识中心已下线：本文件只保留 composer 状态与 session 路由仍 import 的接口，
 * 全部为空实现——不选中、不迁移、不写 `Session.metadata.kn_id`。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

export const KNOWLEDGE_METADATA_KEY = "kn_id";

/** 知识中心已下线：不生成 kn_id 元数据。 */
export function knowledgeMetadataFromIds(_knowledgeBaseIds: string[]): Record<string, string> {
  return {};
}

/** 知识中心已下线：不再从会话元数据读回选择。 */
export function knowledgeIdsFromMetadata(_metadata: unknown): string[] {
  return [];
}

/** 知识中心已下线：选择集合恒为空。 */
export function normalizeKnowledgeSelection(_ids: readonly string[]): string[] {
  return [];
}

/** 知识中心已下线：切换选择不改变任何集合（返回原引用，便于 store 短路）。 */
export function applyKnowledgeSelectionToggle(
  current: readonly string[],
  _knowledgeBaseId: string,
  _selected: boolean,
): readonly string[] {
  return current;
}
