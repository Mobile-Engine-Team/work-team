import { describe, expect, test } from "bun:test";

import { didContentField, firstVisibleDid, visibleDidValue } from "./did";

describe("visibleDidValue", () => {
  test("returns a trimmed DID string", () => {
    expect(visibleDidValue("  did:cmt:main:ai:ioa:skill:abc  ")).toBe(
      "did:cmt:main:ai:ioa:skill:abc",
    );
  });

  test("hides missing or blank values", () => {
    expect(visibleDidValue(undefined)).toBeNull();
    expect(visibleDidValue("")).toBeNull();
    expect(visibleDidValue("   ")).toBeNull();
    expect(visibleDidValue(123)).toBeNull();
  });
});

describe("firstVisibleDid", () => {
  test("picks the first visible source", () => {
    expect(firstVisibleDid("", "  did:list  ", "did:detail")).toBe("did:list");
    expect(firstVisibleDid(undefined, null, "did:detail")).toBe("did:detail");
  });

  test("returns null when every source is empty", () => {
    expect(firstVisibleDid(undefined, "", "  ")).toBeNull();
  });
});

describe("didContentField", () => {
  test("spreads a trimmed didContent", () => {
    expect(didContentField("  did:cmt:example  ")).toEqual({ didContent: "did:cmt:example" });
  });

  test("spreads nothing when the value is empty", () => {
    expect(didContentField(undefined)).toEqual({});
    expect(didContentField("")).toEqual({});
  });
});
