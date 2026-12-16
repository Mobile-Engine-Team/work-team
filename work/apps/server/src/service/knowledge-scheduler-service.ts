/**
 * 知识中心已下线：保留调度器接口供 `server.ts` import，全部为空实现。
 * 启动不建定时任务、不读调度文件、不发 `/knowledge/full_update` 请求。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

import type { KnowledgeFullUpdateClient } from "./knowledge-full-update-client.js";

/** 知识中心已下线：启动不注册任何定时解析任务。 */
export async function initKnowledgeScheduler(_client: KnowledgeFullUpdateClient): Promise<void> {}

/** 知识中心已下线：停止时无任务可清理。 */
export function stopKnowledgeScheduler(): void {}
