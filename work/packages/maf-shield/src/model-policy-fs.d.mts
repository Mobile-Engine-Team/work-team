import type { MafModelPolicy } from "./model-policy.d.mts";

/**
 * 按 mtime+size 缓存的 models.json 读取器：hook/宿主闸门都是热路径，不能每次都
 * 读盘解析，但也必须在用户改开关后立刻看到新值。
 *
 * 文件缺失或损坏时返回默认关闭策略。
 */
export function createMafPolicyReader(file: string): () => MafModelPolicy;
