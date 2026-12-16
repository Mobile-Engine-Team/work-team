import type { ModelRef } from "./types";

// Cross-runtime fallback. Desktop-local new-task Auto is intentionally
// resolved in new-task-model-selection instead of changing this global value.
export const DEFAULT_MODEL: ModelRef = {
  providerID: "juzhi-dsv4",
  modelID: "dsv4",
};
