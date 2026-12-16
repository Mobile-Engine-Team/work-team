/**
 * 知识中心已下线：保留组件壳供 `providers` import。
 * 不挂载任何授权确认弹窗、不订阅任何事件。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */
export function LingxiAuthConfirmHost() {
  return null;
}
