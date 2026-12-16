import { beforeEach, describe, expect, it } from "bun:test";

import {
  forgetPendingSessionTitle,
  peekPendingSessionTitle,
  rememberPendingSessionTitle,
  usePendingSessionTitleStore,
} from "./pending-session-title-store";

describe("pending session title store", () => {
  beforeEach(() => {
    usePendingSessionTitleStore.setState({ byId: {} });
  });

  it("keeps the first user message and ignores later ones", () => {
    rememberPendingSessionTitle("ses_1", "git");
    rememberPendingSessionTitle("ses_1", "later message that should not win");
    expect(peekPendingSessionTitle("ses_1")).toBe("git");
  });

  it("does not store an empty message", () => {
    rememberPendingSessionTitle("ses_1", "   ");
    expect(peekPendingSessionTitle("ses_1")).toBeUndefined();
  });

  it("forgets the preview when the session is deleted", () => {
    rememberPendingSessionTitle("ses_1", "git");
    forgetPendingSessionTitle("ses_1");
    expect(peekPendingSessionTitle("ses_1")).toBeUndefined();
  });
});
