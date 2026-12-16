// 知识中心已下线：保留启动引导接口供 electron/main.mjs import，为空实现。
// 不创建 <mobileworkRoot>/knowledge 及子目录、不读写任何知识库文件。
//
// 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。

/**
 * 知识中心已下线：启动期不再初始化知识库目录。
 * 返回 `{ ok: true }` 让既有的「失败只告警不阻断启动」分支自然跳过。
 */
export async function bootstrapKnowledgeDirs() {
  return { ok: true };
}
