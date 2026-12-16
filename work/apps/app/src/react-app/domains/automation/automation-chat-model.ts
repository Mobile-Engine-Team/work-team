import { AUTO_MODEL_REF, isAutoModelRef } from "@openwork/mobilework-paths/constants";

import type { ModelRef } from "@/app/types";

/** 任务里表示「自动」的模型值：主进程 createJobs 要求 model 非空，引擎按 mw-auto/auto 路由。 */
export const AUTOMATION_AUTO_MODEL_VALUE = `${AUTO_MODEL_REF.providerID}/${AUTO_MODEL_REF.modelID}`;

/** 选择结果落库时的 model 值：null 表示自动，写成引擎可见的自动身份。 */
export function automationJobModelValue(model: string | null): string {
  return model ?? AUTOMATION_AUTO_MODEL_VALUE;
}

/**
 * 会话 → 定时任务：任务模型的选择规则（纯函数，便于单测）。
 *
 * 背景：用户在会话里选过模型后让助手建定时任务，任务原先取「工作区/全局默认模型」，
 * 可能是另一个已下架模型，列表里显示「模型已下架」。现在优先采用会话里记住的模型；
 * 只有能确认在可选目录里才落库，否则回退「自动」（model 为空）。
 */
export function resolveAutomationChatModel(input: {
  /** 会话里记住的模型（用户显式切换过才有）。 */
  sessionModel: ModelRef | null;
  /** 工作区/全局默认模型（会话没有记住时的兜底）。 */
  storedModel: ModelRef;
  /** 可选模型 value 列表（`providerID/modelID`）；null 表示目录没拿到，一律回退自动。 */
  selectableValues: readonly string[] | null;
}): string | null {
  const selectable = input.selectableValues ? new Set(input.selectableValues) : null;
  const usable = (ref: ModelRef | null): string | null => {
    if (!ref || isAutoModelRef(ref) || !selectable) return null;
    const value = `${ref.providerID}/${ref.modelID}`;
    return selectable.has(value) ? value : null;
  };
  const fromSession = usable(input.sessionModel);
  if (fromSession) return fromSession;
  // 会话里明确选过模型（含「自动」）就以会话为准：不可用直接回退自动，不再拿默认模型顶替。
  if (input.sessionModel) return null;
  return usable(input.storedModel);
}

/** 从偏好设置 JSON 里读某个会话记住的模型；格式不完整按没有处理。 */
export function rememberedSessionModel(
  prefs: unknown,
  sessionKey: string,
): ModelRef | null {
  if (!prefs || typeof prefs !== "object" || !sessionKey) return null;
  const map = Reflect.get(prefs, "sessionLastModelByKey");
  if (!map || typeof map !== "object") return null;
  const entry = Reflect.get(map, sessionKey);
  if (!entry || typeof entry !== "object") return null;
  const providerID = Reflect.get(entry, "providerID");
  const modelID = Reflect.get(entry, "modelID");
  if (typeof providerID !== "string" || typeof modelID !== "string") return null;
  const provider = providerID.trim();
  const model = modelID.trim();
  return provider && model ? { providerID: provider, modelID: model } : null;
}

/**
 * 直接读浏览器偏好里的会话模型。
 * 公众版偏好按账号命名空间存（`openwork.preferences.<accountId>`），政企版仍是全局键，
 * 两处都读一次，避免两分支各复制一份键名逻辑。
 */
export function readRememberedSessionModel(
  accountId: string,
  sessionKey: string,
): ModelRef | null {
  if (typeof window === "undefined" || !sessionKey) return null;
  const keys = [`openwork.preferences.${accountId}`, "openwork.preferences"];
  for (const key of keys) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const model = rememberedSessionModel(JSON.parse(raw), sessionKey);
      if (model) return model;
    } catch {
      /* 单个键解析失败继续看下一个 */
    }
  }
  return null;
}
