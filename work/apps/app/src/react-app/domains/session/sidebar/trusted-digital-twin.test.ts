import { describe, expect, test } from "bun:test";

import { visibleDigitalEmployeeDid } from "./trusted-digital-twin";

describe("visibleDigitalEmployeeDid", () => {
  test("re-exports visibleDidValue", () => {
    expect(visibleDigitalEmployeeDid("  did:cmt:main:rpa:0:abc  ")).toBe(
      "did:cmt:main:rpa:0:abc",
    );
    expect(visibleDigitalEmployeeDid("")).toBeNull();
  });
});
