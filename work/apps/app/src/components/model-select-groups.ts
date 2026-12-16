import { isAutoModelRef } from "@openwork/mobilework-paths/constants";

import type { ModelOption, ModelRef } from "@/app/types";

export function modelOptionKey(model: Pick<ModelRef, "providerID" | "modelID">) {
  return JSON.stringify([model.providerID, model.modelID]);
}

function providerDisplayName(providerId: string) {
  return providerId
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export type ModelSupplierGroup = {
  id: string;
  supplier: string;
  models: ModelOption[];
};

export type ModelSupplierGrouping = {
  supplierGroups: ModelSupplierGroup[];
  customModels: ModelOption[];
};

function normalizeSupplierName(supplier: string) {
  return supplier.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function formatModelSeriesLabel(template: string, supplier: string) {
  const marker = "{provider}";
  const markerIndex = template.indexOf(marker);
  if (markerIndex < 0) return `${supplier} ${template}`.trim();

  const before = template.slice(0, markerIndex);
  const after = template.slice(markerIndex + marker.length);
  const suffix = after.trim();
  if (suffix && supplier.toLowerCase().endsWith(suffix.toLowerCase())) {
    return `${before}${supplier}`;
  }

  const separator = after && !/^\s/u.test(after) && !/\p{Script=Han}$/u.test(supplier)
    ? " "
    : "";
  return `${before}${supplier}${separator}${after}`;
}

/**
 * Groups selectable models by the provider name reported by the runtime.
 * Auto is a separate user intent, while saved user models share one custom group.
 */
export function groupModelOptionsBySupplier(
  modelOptions: ModelOption[],
  savedCustomKeys: ReadonlySet<string>,
): ModelSupplierGrouping {
  const suppliers = new Map<string, ModelSupplierGroup>();
  const customModels: ModelOption[] = [];

  for (const option of modelOptions) {
    if (isAutoModelRef(option)) continue;

    if (savedCustomKeys.has(modelOptionKey(option))) {
      customModels.push(option);
      continue;
    }

    const supplier = option.description?.trim() || providerDisplayName(option.providerID);
    const normalizedSupplier = normalizeSupplierName(supplier);
    const existing = suppliers.get(normalizedSupplier);
    if (existing) {
      existing.models.push(option);
    } else {
      suppliers.set(normalizedSupplier, {
        id: `supplier:${normalizedSupplier}`,
        supplier,
        models: [option],
      });
    }
  }

  return {
    supplierGroups: [...suppliers.values()],
    customModels,
  };
}
