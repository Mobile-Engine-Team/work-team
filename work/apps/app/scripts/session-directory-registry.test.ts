import { beforeEach, describe, expect, it } from "bun:test";

import {
  forgetSessionDirectory,
  registerSessionDirectory,
  resetSessionDirectoryRegistry,
  resolveSessionDirectory,
} from "../src/app/lib/session-directory-registry";

describe("session-directory-registry", () => {
  beforeEach(() => {
    resetSessionDirectoryRegistry();
  });

  it("resolves a registered directory", () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_abc");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe("/root/dir_abc");
  });

  it("returns null for an unknown session", () => {
    expect(resolveSessionDirectory("ws1", "missing")).toBe(null);
  });

  it("scopes entries by workspace id", () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_abc");
    expect(resolveSessionDirectory("ws2", "ses1")).toBe(null);
  });

  it("ignores empty and whitespace-only directories", () => {
    registerSessionDirectory("ws1", "ses1", "");
    registerSessionDirectory("ws1", "ses2", "   ");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe(null);
    expect(resolveSessionDirectory("ws1", "ses2")).toBe(null);
  });

  it("trims the stored directory", () => {
    registerSessionDirectory("ws1", "ses1", "  /root/dir_abc  ");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe("/root/dir_abc");
  });

  it("overwrites a previous registration", () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_a");
    registerSessionDirectory("ws1", "ses1", "/root/dir_b");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe("/root/dir_b");
  });

  it("does not fold case on ids or directories", () => {
    registerSessionDirectory("ws1", "SES1", "/Root/Dir");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe(null);
    expect(resolveSessionDirectory("ws1", "SES1")).toBe("/Root/Dir");
  });

  it("forgets a registration", () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_abc");
    forgetSessionDirectory("ws1", "ses1");
    expect(resolveSessionDirectory("ws1", "ses1")).toBe(null);
  });

  it("forget only affects the exact workspace/session pair", () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_a");
    registerSessionDirectory("ws1", "ses2", "/root/dir_b");
    forgetSessionDirectory("ws1", "ses1");
    expect(resolveSessionDirectory("ws1", "ses2")).toBe("/root/dir_b");
  });
});
