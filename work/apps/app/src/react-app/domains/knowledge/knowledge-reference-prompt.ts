/**
 * 知识中心已下线：本文件只保留 shell 仍 import 的 system prompt 拼装接口，为空实现。
 * 不解析引用目标、不注入知识库段。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

export type KnowledgeReferenceTarget = {
  id: string;
  name: string;
  desc: string;
  vault: string;
};

/** 知识中心已下线：不解析引用目标。 */
export async function resolveKnowledgeReferenceTargets(
  _selectedIds: string[],
): Promise<KnowledgeReferenceTarget[] | null> {
  return null;
}

/** 知识中心已下线：不注入知识库引用段。 */
export function buildKnowledgeReferenceSystemPrompt(
  _targets: KnowledgeReferenceTarget[] | null,
): string | null {
  return null;
}
