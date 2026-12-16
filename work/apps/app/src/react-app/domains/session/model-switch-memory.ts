import type { ModelRef } from "@/app/types";
import type { LocalPreferences } from "@/react-app/kernel/local-provider";
import type { RememberedModel } from "@/react-app/kernel/model-config";
import type { SessionModelRegistry } from "@/react-app/domains/session/session-model-snapshot";

/** 会话级记忆容量上限:超出按 switchedAt 淘汰最旧(自包含,不依赖会话删除事件)。 */
export const SESSION_LAST_MODEL_LIMIT = 500;

/**
 * 「模型切换记忆」唯一写入入口:picker 选中即调用,无需发送。
 * - 始终刷新用户级 lastSwitchedModel(新建任务草稿默认勾选);
 * - 传入 sessionKey 时同时写会话级 sessionLastModelByKey(打开历史任务默认勾选)。
 * 程序化写入(fork/首发回填/预创建注入)不得走这里 —— 记忆语义是「用户显式切换」。
 */
export function rememberModelSwitch(input: {
  setPrefs: (updater: (previous: LocalPreferences) => LocalPreferences) => void;
  model: ModelRef;
  sessionKey?: string;
}): void {
  const providerID = input.model.providerID.trim();
  const modelID = input.model.modelID.trim();
  if (!providerID || !modelID) return;
  const entry: RememberedModel = {
    providerID,
    modelID,
    switchedAt: Date.now(),
  };
  input.setPrefs((previous) => ({
    ...previous,
    lastSwitchedModel: entry,
    sessionLastModelByKey: input.sessionKey
      ? upsertSessionLastModel(previous.sessionLastModelByKey, input.sessionKey, entry)
      : previous.sessionLastModelByKey,
  }));
}

function upsertSessionLastModel(
  current: Record<string, RememberedModel>,
  key: string,
  entry: RememberedModel,
): Record<string, RememberedModel> {
  const next: Record<string, RememberedModel> = { ...current, [key]: entry };
  const keys = Object.keys(next);
  if (keys.length <= SESSION_LAST_MODEL_LIMIT) return next;
  const evictCount = keys.length - SESSION_LAST_MODEL_LIMIT;
  const oldestKeys = keys
    .map((candidate) => ({ candidate, switchedAt: next[candidate].switchedAt }))
    .sort((left, right) => left.switchedAt - right.switchedAt)
    .slice(0, evictCount)
    .map(({ candidate }) => candidate);
  for (const oldestKey of oldestKeys) delete next[oldestKey];
  return next;
}

/**
 * 启动时把会话级记忆种子进 SessionModelRegistry:历史任务打开即勾选
 * 「最后切换的模型」。observedServerByKey 刻意留空 —— 种子值代表用户显式
 * 切换,applySessionModelSnapshot 的接受条件(!current ||
 * sameModel(current, previousServer))因此判 false,引擎快照(最后一次
 * 发送的模型)不会覆盖记忆的切换值,这正是 registry「用户显式选择优先」
 * 的既有语义。
 */
export function seedSessionModelRegistryFromMemory(
  sessionLastModelByKey: Record<string, RememberedModel>,
): SessionModelRegistry {
  const selectedByKey: Record<string, ModelRef> = {};
  for (const [key, entry] of Object.entries(sessionLastModelByKey)) {
    selectedByKey[key] = {
      providerID: entry.providerID,
      modelID: entry.modelID,
    };
  }
  return { selectedByKey, observedServerByKey: {} };
}
