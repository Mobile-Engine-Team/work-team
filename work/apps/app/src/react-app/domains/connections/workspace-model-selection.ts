import { DEFAULT_MODEL } from "../../../app/model-default";
import type { ModelRef } from "../../../app/types";

function modelKey(model: ModelRef): string {
  return `${model.providerID}/${model.modelID}`;
}

export function resolveWorkspaceModelSelection(input: {
  workspaceId: string;
  workspaceModelById: Record<string, ModelRef>;
  globalDefault: ModelRef | null;
  runtimeDefault: ModelRef | null;
  options: Array<Pick<ModelRef, "providerID" | "modelID">>;
}): ModelRef | null {
  const available = new Set(input.options.map(modelKey));
  const candidates = [
    input.workspaceModelById[input.workspaceId] ?? null,
    input.globalDefault,
    // MobileWork's product default precedes the engine default. Candidates
    // absent from the target runtime are skipped, which keeps desktop-only
    // defaults from leaking into remote workspaces.
    DEFAULT_MODEL,
    input.runtimeDefault,
    input.options[0] ?? null,
  ];
  for (const candidate of candidates) {
    if (candidate && available.has(modelKey(candidate))) {
      return { providerID: candidate.providerID, modelID: candidate.modelID };
    }
  }
  return null;
}
