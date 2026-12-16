import type { ModelRef } from "@/app/types";

export type SessionModelRegistry = {
  selectedByKey: Record<string, ModelRef>;
  observedServerByKey: Record<string, ModelRef>;
};

export function createSessionModelRegistry(): SessionModelRegistry {
  return { selectedByKey: {}, observedServerByKey: {} };
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
  return Boolean(
    left &&
      right &&
      left.providerID === right.providerID &&
      left.modelID === right.modelID,
  );
}

export function setSessionModelSelection(
  registry: SessionModelRegistry,
  key: string,
  model: ModelRef | null,
): SessionModelRegistry {
  const current = registry.selectedByKey[key];
  if (sameModel(current, model) || (!current && !model)) return registry;

  const selectedByKey = { ...registry.selectedByKey };
  if (model) selectedByKey[key] = { ...model };
  else delete selectedByKey[key];
  return { ...registry, selectedByKey };
}

export function applySessionModelSnapshot(
  registry: SessionModelRegistry,
  key: string,
  incoming: ModelRef,
): SessionModelRegistry {
  const current = registry.selectedByKey[key];
  const previousServer = registry.observedServerByKey[key];
  const acceptSnapshot = !current || sameModel(current, previousServer);
  const selected = acceptSnapshot ? incoming : current;
  const selectedChanged = !sameModel(current, selected);
  const observedChanged = !sameModel(previousServer, incoming);
  if (!selectedChanged && !observedChanged) return registry;

  return {
    selectedByKey: selectedChanged
      ? { ...registry.selectedByKey, [key]: { ...selected } }
      : registry.selectedByKey,
    observedServerByKey: observedChanged
      ? { ...registry.observedServerByKey, [key]: { ...incoming } }
      : registry.observedServerByKey,
  };
}
