import { describe, expect, it } from "bun:test";

import {
  applySessionModelSnapshot,
  createSessionModelRegistry,
  setSessionModelSelection,
} from "./session-model-snapshot";

const AUTO = { providerID: "mw-auto", modelID: "auto" };
const GLM = { providerID: "zhipu", modelID: "glm" };
const DSV4 = { providerID: "juzhi-dsv4", modelID: "dsv4" };

describe("session model snapshot reconciliation", () => {
  it("initializes an unresolved session from the server snapshot", () => {
    const next = applySessionModelSnapshot(createSessionModelRegistry(), "ws::a", AUTO);
    expect(next.selectedByKey["ws::a"]).toEqual(AUTO);
    expect(next.observedServerByKey["ws::a"]).toEqual(AUTO);
  });

  it("preserves a user selection from a late old snapshot and later converges", () => {
    let registry = applySessionModelSnapshot(createSessionModelRegistry(), "ws::a", AUTO);
    registry = setSessionModelSelection(registry, "ws::a", GLM);

    registry = applySessionModelSnapshot(registry, "ws::a", AUTO);
    expect(registry.selectedByKey["ws::a"]).toEqual(GLM);

    registry = applySessionModelSnapshot(registry, "ws::a", GLM);
    expect(registry.selectedByKey["ws::a"]).toEqual(GLM);
    expect(registry.observedServerByKey["ws::a"]).toEqual(GLM);

    registry = applySessionModelSnapshot(registry, "ws::a", DSV4);
    expect(registry.selectedByKey["ws::a"]).toEqual(DSV4);
  });

  it("isolates reconciliation state by session key", () => {
    let registry = applySessionModelSnapshot(createSessionModelRegistry(), "ws::a", AUTO);
    registry = setSessionModelSelection(registry, "ws::a", GLM);
    registry = applySessionModelSnapshot(registry, "ws::b", DSV4);

    expect(registry.selectedByKey["ws::a"]).toEqual(GLM);
    expect(registry.selectedByKey["ws::b"]).toEqual(DSV4);
  });
});
