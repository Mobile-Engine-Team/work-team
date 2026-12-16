import { describe, expect, test } from "bun:test";

import { clientProductVersion } from "./client-product-version";
import { PRODUCT_VERSION } from "./brand";

describe("clientProductVersion", () => {
  test("uses the settings client version when the desktop build provides one", () => {
    expect(clientProductVersion({ productVersion: "MW-V1.0.9" })).toBe("MW-V1.0.9");
  });

  test("falls back to the packaged product version when the desktop build has none", () => {
    expect(clientProductVersion(null)).toBe(PRODUCT_VERSION);
    expect(clientProductVersion({ productVersion: "  " })).toBe(PRODUCT_VERSION);
  });
});
