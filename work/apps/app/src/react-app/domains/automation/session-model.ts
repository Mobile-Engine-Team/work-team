import type { ModelRef } from "@/app/types";

/**
 * 把任务里保存的模型字符串（`providerID/modelID`）解析成 ModelRef。
 * modelID 允许自带 “/”（如 `moma-dsv4/moma/dsv4`），按第一个 “/” 切分。
 */
export function modelRefFromJobModel(value: string | undefined | null): ModelRef | null {
  const trimmed = String(value ?? "").trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  return { providerID: trimmed.slice(0, slash), modelID: trimmed.slice(slash + 1) };
}
