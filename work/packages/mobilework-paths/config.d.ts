/** 引擎侧记忆子系统（session_memory / auto_extract）的产品默认值：全部关闭。 */
export const ENGINE_MEMORY_DEFAULTS: { session_memory: false; auto_extract: false };
export function ensureMobileworkRuntimeConfig(workspaceRoot: string): Promise<string>;
export function ensureMobileworkConfig(workspaceRoot: string): Promise<string>;
