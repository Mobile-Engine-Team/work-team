import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createMobileWorkTraceId,
  redactMobileWorkDiagnosticText,
  redactMobileWorkDiagnosticValue,
} from "./error-diagnostics.mjs";

describe("error diagnostics", () => {
  it("redacts credentials, contact details and local paths", () => {
    const input = [
      "Authorization: Bearer abc.def",
      "https://example.test/callback?token=secret&code=oauth-code",
      "user@example.test +8613812345678",
      "/Users/noah/private/config.json C:\\Users\\noah\\secret.txt",
    ].join("\n");
    const result = redactMobileWorkDiagnosticText(input);

    assert.doesNotMatch(result, /abc\.def|secret&|oauth-code|user@example|13812345678|noah/);
    assert.match(result, /\[REDACTED\]/);
    assert.match(result, /\[REDACTED_EMAIL\]/);
    assert.match(result, /\[REDACTED_PHONE\]/);
    assert.match(result, /\[REDACTED_PATH\]/);
  });

  it("redacts sensitive object keys recursively", () => {
    const result = redactMobileWorkDiagnosticValue({
      token: "secret",
      nested: { apiKey: "key", message: "failed for admin@example.test" },
    });

    assert.deepEqual(result, {
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]", message: "failed for [REDACTED_EMAIL]" },
    });
  });

  it("handles circular diagnostic objects", () => {
    const diagnostic = { token: "secret" };
    diagnostic.self = diagnostic;

    assert.deepEqual(redactMobileWorkDiagnosticValue(diagnostic), {
      token: "[REDACTED]",
      self: "[Circular]",
    });
  });

  it("creates a non-empty trace id", () => {
    assert.ok(createMobileWorkTraceId("test"));
  });
});
