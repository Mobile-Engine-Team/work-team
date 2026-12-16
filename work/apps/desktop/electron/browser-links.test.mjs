import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  isAllowedExternalUrl,
  isHttpUrl,
  isLocalWindowOpenTarget,
  normalizeHttpBrowserUrl,
  shouldOpenBrowserTabTargetExternally,
} from "./browser-links.mjs";

describe("isHttpUrl", () => {
  it("matches web URLs that the built-in browser can navigate", () => {
    assert.equal(isHttpUrl("http://cmitoa.hq.cmcc/portal-new/index"), true);
    assert.equal(isHttpUrl("https://example.com/path"), true);
  });

  it("rejects non-web and malformed URLs", () => {
    assert.equal(isHttpUrl("mailto:help@example.com"), false);
    assert.equal(isHttpUrl("about:blank"), false);
    assert.equal(isHttpUrl("not a url"), false);
  });
});

describe("normalizeHttpBrowserUrl", () => {
  it("normalizes arbitrary HTTP and HTTPS business URLs without a host allowlist", () => {
    assert.equal(normalizeHttpBrowserUrl(" https://example.com/path "), "https://example.com/path");
    assert.equal(
      normalizeHttpBrowserUrl("http://cmitoa.hq.cmcc/portal-new/index"),
      "http://cmitoa.hq.cmcc/portal-new/index",
    );
  });

  it("rejects non-web protocols, local paths, and incomplete URLs", () => {
    for (const value of [
      "file:///C:/work/report.html",
      "data:text/html,hello",
      "chrome://settings",
      "C:\\work\\report.html",
      "/tmp/report.html",
      "example.com",
      "http:foo",
      "https:foo",
      "",
    ]) {
      assert.throws(
        () => normalizeHttpBrowserUrl(value),
        /Target navigation URL must be an absolute HTTP or HTTPS URL/,
        value,
      );
    }
  });
});

describe("isAllowedExternalUrl", () => {
  it("allows http(s) and mailto, including intranet http and UAT portal", () => {
    assert.equal(isAllowedExternalUrl("http://cmitoa.hq.cmcc/portal-new/index"), true);
    assert.equal(isAllowedExternalUrl("http://36.137.202.167:8081/mw2yunxi/api/bbsweb/#/agentCenter/myUsage?platform=mobilework"), true);
    assert.equal(isAllowedExternalUrl("https://example.com/path?q=1#hash"), true);
    assert.equal(isAllowedExternalUrl("HTTPS://Example.COM/Path"), true);
    assert.equal(isAllowedExternalUrl("mailto:help@example.com"), true);
    assert.equal(isAllowedExternalUrl("mailto:sales@mobilework.cn?subject=MobileWork%20团队版咨询"), true);
    assert.equal(isAllowedExternalUrl("  https://example.com/path  "), true);
    // WHATWG 会把 "http:foo" 规范成 http://foo/，仍是可打开的内网/公网 http 地址。
    assert.equal(isAllowedExternalUrl("http:foo"), true);
  });

  it("rejects OS-handled file/custom protocols that can launch local apps", () => {
    for (const value of [
      "file:///C:/Windows/notepad.exe",
      "file:///tmp/report.html",
      "smb://fileserver/share",
      "openwork://oidc/callback?code=1",
      "myapp://payload",
      "tel:+8613800000000",
      "x-apple.systempreferences:com.apple.preference.security",
      "javascript:alert(1)",
      "data:text/html,hello",
      "about:blank",
      "blob:https://example.com/1",
    ]) {
      assert.equal(isAllowedExternalUrl(value), false, value);
    }
  });

  it("rejects malformed input and mailto header injection", () => {
    for (const value of [
      "",
      "   ",
      "not a url",
      "example.com",
      "http://",
      "https:",
      "mailto:",
      "mailto:a@b.c\r\nBcc: victim@example.com",
      "https://example.com/\npath",
      "C:\\work\\report.html",
      "/tmp/report.html",
      null,
      undefined,
      42,
      {},
    ]) {
      assert.equal(isAllowedExternalUrl(value), false, String(value));
    }
  });
});

describe("shouldOpenBrowserTabTargetExternally", () => {
  it("allows only the explicitly supported external protocol", () => {
    assert.equal(shouldOpenBrowserTabTargetExternally("mailto:help@example.com"), true);
  });

  it("does not let untrusted pages invoke files or arbitrary OS handlers", () => {
    assert.equal(shouldOpenBrowserTabTargetExternally("file:///tmp/report.html"), false);
    assert.equal(shouldOpenBrowserTabTargetExternally("custom-handler:payload"), false);
    assert.equal(
      shouldOpenBrowserTabTargetExternally("x-apple.systempreferences:notifications"),
      false,
    );
    assert.equal(shouldOpenBrowserTabTargetExternally("https://example.com/"), false);
    assert.equal(shouldOpenBrowserTabTargetExternally("javascript:void(0)"), false);
  });
});

describe("isLocalWindowOpenTarget", () => {
  it("keeps loopback web targets in Electron child windows", () => {
    assert.equal(isLocalWindowOpenTarget("http://localhost:5173/settings"), true);
    assert.equal(isLocalWindowOpenTarget("https://127.0.0.1:8443/preview"), true);
    assert.equal(isLocalWindowOpenTarget("http://[::1]:5173/"), true);
  });

  it("no longer treats local files as child-window targets", () => {
    assert.equal(isLocalWindowOpenTarget("file:///tmp/report.html"), false);
    assert.equal(isLocalWindowOpenTarget("file:///C:/Windows/notepad.exe"), false);
  });

  it("does not confuse loopback-looking external hosts with local targets", () => {
    assert.equal(isLocalWindowOpenTarget("https://localhost.example/"), false);
    assert.equal(isLocalWindowOpenTarget("https://127.0.0.1.example/"), false);
    assert.equal(isLocalWindowOpenTarget("x-apple.systempreferences:notifications"), false);
  });
});
