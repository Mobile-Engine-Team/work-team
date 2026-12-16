import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { hasLocalWorkspaceForPrewarm } from "./workspace-registry.mjs";

describe("hasLocalWorkspaceForPrewarm", () => {
  it("treats runtime-known workspace paths as having a local workspace", () => {
    assert.equal(
      hasLocalWorkspaceForPrewarm({ knownWorkspacePaths: ["/tmp/ws"] }),
      true,
    );
  });

  it("reports first launch when nothing is known", () => {
    assert.equal(
      hasLocalWorkspaceForPrewarm({ knownWorkspacePaths: [] }),
      false,
    );
  });

  it("ignores blank path entries", () => {
    assert.equal(
      hasLocalWorkspaceForPrewarm({ knownWorkspacePaths: ["", "  "] }),
      false,
    );
  });

  it("tolerates a non-array input", () => {
    assert.equal(
      hasLocalWorkspaceForPrewarm({ knownWorkspacePaths: null }),
      false,
    );
  });
});
