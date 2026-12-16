import { currentPrefsStorageKey } from "../../app/lib/preferences-storage";
import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_MODEL,
  MODEL_PREF_KEY,
  SESSION_MODEL_PREF_KEY,
  VARIANT_PREF_KEY,
} from "../../app/constants";
import type { ModelRef } from "../../app/types";
import {
  formatModelRef,
  parseModelRef,
} from "../../app/utils";
import { isOpencodeZenProvider } from "../../app/utils/providers";
import { normalizeModelBehaviorValue } from "../../app/lib/model-behavior";

export type SessionChoiceOverride = {
  model?: ModelRef | null;
  variant?: string | null;
};

export type ModelPickerTarget = "default" | "session";

const hasOwn = <K extends PropertyKey>(
  value: object,
  key: K,
): value is Record<K, unknown> =>
  Object.prototype.hasOwnProperty.call(value, key);

export function sessionModelOverridesKey(workspaceId: string): string {
  return `${SESSION_MODEL_PREF_KEY}.${workspaceId}`;
}

export function workspaceModelVariantsKey(workspaceId: string): string {
  return `${VARIANT_PREF_KEY}.${workspaceId}`;
}

const normalizeVariantOverride = (value: unknown) => {
  if (typeof value === "string") return normalizeModelBehaviorValue(value);
  if (value == null) return null;
  return null;
};

const parseStoredModel = (value: unknown) => {
  if (typeof value === "string") return parseModelRef(value);
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.providerID === "string" &&
    typeof record.modelID === "string"
  ) {
    return { providerID: record.providerID, modelID: record.modelID };
  }
  return null;
};

/** 模型切换记忆的单条记录:模型身份 + 切换时刻(用于会话级 LRU 淘汰)。 */
export type RememberedModel = {
  providerID: string;
  modelID: string;
  switchedAt: number;
};

/**
 * Normalize the user-level "last switched model" memory read from persisted
 * preferences. Partially-written or corrupted entries (missing fields, wrong
 * types, blank ids) degrade to null so the draft chain falls back to Auto.
 */
export function normalizeRememberedModel(value: unknown): RememberedModel | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const providerID = typeof record.providerID === "string" ? record.providerID.trim() : "";
  const modelID = typeof record.modelID === "string" ? record.modelID.trim() : "";
  const switchedAt =
    typeof record.switchedAt === "number" && Number.isFinite(record.switchedAt)
      ? record.switchedAt
      : 0;
  if (!providerID || !modelID) return null;
  return { providerID, modelID, switchedAt };
}

/**
 * Normalize the session-scoped "last switched model" map. Keys follow
 * sessionModelKey(workspaceId, sessionId); malformed entries are dropped
 * individually so one bad record cannot wipe the whole map.
 */
export function normalizeSessionLastModelMap(
  value: unknown,
): Record<string, RememberedModel> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const normalized: Record<string, RememberedModel> = {};
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    const id = key.trim();
    const entry = normalizeRememberedModel(candidate);
    if (!id || !entry) continue;
    normalized[id] = entry;
  }
  return normalized;
}

/**
 * Normalize workspace-scoped model preferences read from persisted settings.
 * Older builds did not have this field, while partially-written preferences
 * can contain null, arrays, or malformed model references. Keep only complete
 * entries so callers can safely index the result.
 */
export function normalizeWorkspaceModelById(
  value: unknown,
): Record<string, ModelRef> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const normalized: Record<string, ModelRef> = {};
  for (const [workspaceId, candidate] of Object.entries(
    value as Record<string, unknown>,
  )) {
    const id = workspaceId.trim();
    const model = parseStoredModel(candidate);
    if (!id || !model?.providerID.trim() || !model.modelID.trim()) continue;
    normalized[id] = {
      providerID: model.providerID.trim(),
      modelID: model.modelID.trim(),
    };
  }
  return normalized;
}

const normalizeSessionChoice = (
  value: SessionChoiceOverride | null | undefined,
): SessionChoiceOverride | null => {
  if (!value || typeof value !== "object") return null;
  const next: SessionChoiceOverride = {};
  if (value.model) next.model = value.model;
  if (hasOwn(value, "variant")) {
    next.variant = normalizeModelBehaviorValue(value.variant ?? null);
  }
  return hasOwn(next, "variant") || next.model ? next : null;
};

export function parseSessionChoiceOverrides(
  raw: string | null,
): Record<string, SessionChoiceOverride> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const next: Record<string, SessionChoiceOverride> = {};
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        const model = parseModelRef(value);
        if (model) next[sessionId] = { model };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const model = parseStoredModel(record.model ?? record);
      const choice = normalizeSessionChoice({
        ...(model ? { model } : {}),
        ...(hasOwn(record, "variant")
          ? { variant: normalizeVariantOverride(record.variant) }
          : {}),
      });
      if (choice) next[sessionId] = choice;
    }
    return next;
  } catch {
    return {};
  }
}

export function serializeSessionChoiceOverrides(
  overrides: Record<string, SessionChoiceOverride>,
): string | null {
  const entries = Object.entries(overrides).flatMap(([sessionId, choice]) => {
    const normalized = normalizeSessionChoice(choice);
    return normalized ? [[sessionId, normalized] as const] : [];
  });

  if (!entries.length) return null;

  const payload: Record<string, { model?: string; variant?: string | null }> =
    {};
  for (const [sessionId, choice] of entries) {
    const next: { model?: string; variant?: string | null } = {};
    if (choice.model) next.model = formatModelRef(choice.model);
    if (hasOwn(choice, "variant")) next.variant = choice.variant ?? null;
    payload[sessionId] = next;
  }
  return JSON.stringify(payload);
}

export function parseWorkspaceModelVariants(
  raw: string | null,
  fallbackModel: ModelRef = DEFAULT_MODEL,
): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const normalized = normalizeModelBehaviorValue(raw);
      return normalized ? { [formatModelRef(fallbackModel)]: normalized } : {};
    }
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const normalized = normalizeVariantOverride(value);
      if (normalized) next[key] = normalized;
    }
    return next;
  } catch {
    const normalized = normalizeModelBehaviorValue(raw);
    return normalized ? { [formatModelRef(fallbackModel)]: normalized } : {};
  }
}

export function readStoredDefaultModel(): ModelRef {
  if (typeof window === "undefined") return DEFAULT_MODEL;
  try {
    const stored = window.localStorage.getItem(MODEL_PREF_KEY);
    return parseModelRef(stored) ?? DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

export function writeStoredDefaultModel(model: ModelRef): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MODEL_PREF_KEY, formatModelRef(model));
  } catch {
    // ignore quota errors
  }
}

/** 读取与 LocalProvider 相同的当前账号偏好，不回退其他账号或旧版全局快照。 */
function readCurrentPrefsBlob(): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(currentPrefsStorageKey());
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return Object.fromEntries(Object.entries(parsed));
  } catch {
    return null;
  }
}

/** 只接受身份完整的模型引用：空白 provider/model 的条目按无效丢弃。 */
function parseUsableModel(value: unknown): ModelRef | null {
  const model = parseStoredModel(value);
  if (!model) return null;
  const providerID = model.providerID.trim();
  const modelID = model.modelID.trim();
  if (!providerID || !modelID) return null;
  return { providerID, modelID };
}

/** 当前账号的工作区选择与默认模型；产品预置默认仍是最后一档。 */
export function readAutomationModelPreferences(
  workspaceId: string | null | undefined,
): { workspaceModel: ModelRef | null; defaultModel: ModelRef | null } {
  if (typeof window === "undefined") return { workspaceModel: null, defaultModel: null };
  const blob = readCurrentPrefsBlob();
  const id = workspaceId?.trim() ?? "";
  const byWorkspace = blob?.workspaceModelById;
  const entry: unknown = id && byWorkspace && typeof byWorkspace === "object" && !Array.isArray(byWorkspace)
    ? Reflect.get(byWorkspace, id) : undefined;
  return { workspaceModel: parseUsableModel(entry), defaultModel: parseUsableModel(blob?.defaultModel) ?? readStoredDefaultModel() };
}

/** 非 React 消费方也从当前账号偏好读取，和界面选择保持一致。 */
export function readStoredWorkspaceModel(workspaceId: string | null | undefined): ModelRef | null {
  return readAutomationModelPreferences(workspaceId).workspaceModel;
}

/** 优先工作区已选模型，再回退账号默认及产品默认，排除已下线服务商。 */
export function readStoredWorkspaceOrDefaultModel(workspaceId: string | null | undefined): ModelRef {
  const preferences = readAutomationModelPreferences(workspaceId);
  if (preferences.workspaceModel && !isOpencodeZenProvider(preferences.workspaceModel.providerID)) {
    return preferences.workspaceModel;
  }
  const defaultModel = preferences.defaultModel ?? readStoredDefaultModel();
  return isOpencodeZenProvider(defaultModel.providerID) ? DEFAULT_MODEL : defaultModel;
}

/**
 * Minimal React hook covering the default model picker state. The richer
 * session/workspace model overrides from context/model-config.ts will be
 * ported incrementally as the session and settings surfaces migrate.
 */
export function useDefaultModel(): [ModelRef, (next: ModelRef) => void] {
  const [model, setModel] = useState<ModelRef>(() => readStoredDefaultModel());

  useEffect(() => {
    writeStoredDefaultModel(model);
  }, [model]);

  const update = useCallback((next: ModelRef) => {
    setModel(next);
  }, []);

  return [model, update];
}
