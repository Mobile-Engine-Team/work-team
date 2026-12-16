import { describe, expect, it } from "bun:test";

import { t } from "../src/i18n";
import {
  describeOpencodeSessionError,
  isAbortErrorText,
} from "../src/react-app/domains/session/sync/usechat-adapter";

const ABORT_LABEL = t("session.run_aborted");

describe("describeOpencodeSessionError — aborts", () => {
  it("maps MessageAbortedError to the friendly label even when data.message is a bare 'Aborted'", () => {
    // This is the exact shape opencode emits on abort; the generic data.message
    // must not shadow the localized label.
    expect(
      describeOpencodeSessionError({ name: "MessageAbortedError", data: { message: "Aborted" } }),
    ).toBe(ABORT_LABEL);
  });

  it("treats a bare 'Aborted' string/message as an abort", () => {
    expect(describeOpencodeSessionError("Aborted")).toBe(ABORT_LABEL);
    expect(describeOpencodeSessionError({ message: "aborted" })).toBe(ABORT_LABEL);
  });

  it("treats a DOMException-style AbortError as an abort", () => {
    const err = new Error("Aborted");
    err.name = "AbortError";
    expect(describeOpencodeSessionError(err)).toBe(ABORT_LABEL);
  });

  it("maps named provider errors to localized labels instead of the raw message", () => {
    expect(
      describeOpencodeSessionError({ name: "ProviderAuthError", data: { message: "bad key" } }),
    ).toBe(t("app.error_provider_auth_failed"));
  });

  it("falls back to the generic label for unrecognized errors, never leaking raw text", () => {
    expect(describeOpencodeSessionError("boom")).toBe(t("app.error_session_failed"));
    expect(describeOpencodeSessionError({ name: "APIError", data: { message: "boom" } }))
      .toBe(t("app.error_session_failed"));
  });
});

describe("isAbortErrorText", () => {
  it("recognizes the rendered abort label", () => {
    expect(isAbortErrorText(ABORT_LABEL)).toBe(true);
  });

  it("rejects other text and empty values", () => {
    expect(isAbortErrorText("bad key")).toBe(false);
    expect(isAbortErrorText("")).toBe(false);
    expect(isAbortErrorText(null)).toBe(false);
  });
});
