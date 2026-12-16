/**
 * 知识中心已下线：保留组件壳供 `app-root` 的 `/knowledge` 路由 import。
 * 路由本身由 `isKnowledgeCenterEnabled()` 拦截（发版构建置 0），因此渲染到
 * 这里的情况不存在；即使被直接挂载也不渲染任何内容、不发请求。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */
export function KnowledgePage() {
  return null;
}
