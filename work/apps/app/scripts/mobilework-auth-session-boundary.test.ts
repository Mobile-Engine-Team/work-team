import { describe, expect, test } from "bun:test";

import { shouldResetSessionOnAccountChange } from "../src/react-app/domains/auth/auth-events";

describe("MobileWork account/session boundary", () => {
  test("resets an active session when switching between signed-in accounts", () => {
    expect(shouldResetSessionOnAccountChange("staff-a", "staff-b")).toBe(true);
  });

  test("does not reset during initial account hydration or repeated renders", () => {
    expect(shouldResetSessionOnAccountChange(null, "staff-a")).toBe(false);
    expect(shouldResetSessionOnAccountChange("default", "staff-a")).toBe(false);
    expect(shouldResetSessionOnAccountChange("staff-a", "staff-a")).toBe(false);
  });
});
