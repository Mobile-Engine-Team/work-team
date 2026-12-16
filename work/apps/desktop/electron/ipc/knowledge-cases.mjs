// 知识中心已下线：保留 IPC 簇工厂供 electron/ipc/index.mjs import，为空实现。
// 所有命令一律返回 NOT_HANDLED（「本簇不处理」），由链式 dispatch 继续后续簇。
//
// 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。

import { NOT_HANDLED } from "./not-handled.mjs";

/** 知识中心已下线：不再处理 knowledgeOpenPath / knowledgeTrashPath。 */
export function createKnowledgeCases(_deps) {
  return async function handleKnowledgeCase(_event, _command, _args) {
    return NOT_HANDLED;
  };
}
