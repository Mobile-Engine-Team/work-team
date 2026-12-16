import { describe, expect, test } from "bun:test";

import { isRecoverableSessionConnectionError } from "../src/react-app/domains/session/sync/retry-policy";
import {
  isConfirmedDesktopInternetDisconnect,
  recoveryRetryDelayForCategoryMs,
  shouldAnnounceDesktopInternetReconnected,
  shouldHoldServerRecoveryReconnectProgress,
  shouldProbeDesktopInternetForActivity,
} from "../src/react-app/domains/session/sync/session-sync";
import { shouldSuppressSessionConnectionError } from "../src/react-app/domains/session/sync/usechat-adapter";

describe("session activity retry state", () => {
  test("recognizes terminal TLS and gateway errors as recoverable connection failures", () => {
    expect(isRecoverableSessionConnectionError("unknown certificate verification error")).toBe(true);
    expect(isRecoverableSessionConnectionError("Bad Gateway: upstream request failed: fetch failed")).toBe(true);
    expect(isRecoverableSessionConnectionError("ProviderModelNotFoundError")).toBe(false);
  });

  test("only hides a terminal error when network recovery owns that turn", () => {
    expect(shouldSuppressSessionConnectionError({
      description: "unknown certificate verification error",
      parentId: "message-a",
      recoveringMessageId: "message-a",
      recovered: false,
    })).toBe(true);
    expect(shouldSuppressSessionConnectionError({
      description: "ProviderModelNotFoundError",
      parentId: "message-a",
      recoveringMessageId: "message-a",
      recovered: false,
    })).toBe(false);
  });

  test("requires two failed desktop probes before declaring the internet disconnected", () => {
    expect(isConfirmedDesktopInternetDisconnect(1)).toBe(false);
    expect(isConfirmedDesktopInternetDisconnect(2)).toBe(true);
  });

  test("probes while a run is thinking as well as responding", () => {
    expect(shouldProbeDesktopInternetForActivity("thinking")).toBe(true);
    expect(shouldProbeDesktopInternetForActivity("responding")).toBe(true);
    expect(shouldProbeDesktopInternetForActivity("idle")).toBe(false);
    expect(shouldProbeDesktopInternetForActivity("waiting")).toBe(false);
  });

  test("waits ten seconds only for confirmed offline recovery", () => {
    expect(recoveryRetryDelayForCategoryMs("offline", 0, null, true)).toBe(10_000);
    expect(recoveryRetryDelayForCategoryMs("offline", 2, null, true)).toBe(10_000);
    expect(recoveryRetryDelayForCategoryMs("offline", 0, null, false)).toBe(1_000);
    expect(recoveryRetryDelayForCategoryMs("network", 0, null, true)).toBe(1_000);
    expect(recoveryRetryDelayForCategoryMs("network", 1, null, true)).toBe(2_000);
  });

  test("announces reconnection only after a confirmed desktop internet outage", () => {
    expect(shouldAnnounceDesktopInternetReconnected("offline")).toBe(true);
    expect(shouldAnnounceDesktopInternetReconnected("network")).toBe(false);
    expect(shouldAnnounceDesktopInternetReconnected("stream-eof")).toBe(false);
  });

  test("does not let server retry progress replace a just-restored internet status", () => {
    expect(shouldHoldServerRecoveryReconnectProgress({
      now: 1_000,
      holdUntil: 3_000,
      phase: "reconnecting",
    })).toBe(true);
    expect(shouldHoldServerRecoveryReconnectProgress({
      now: 1_000,
      holdUntil: 3_000,
      phase: "paused",
    })).toBe(false);
    expect(shouldHoldServerRecoveryReconnectProgress({
      now: 3_000,
      holdUntil: 3_000,
      phase: "waiting",
    })).toBe(false);
  });
});
