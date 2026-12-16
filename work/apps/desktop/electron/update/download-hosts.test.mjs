// download-hosts.mjs：下载地址主机白名单判定的单测。
//
// 覆盖：条目解析（域名 / host:port / 完整 origin / 大小写 / 末尾点 / 非法条目）、
// 允许集合构造（同源主机 + 预设清单、去重、非法条目跳过）、下载地址判定
// （端口口径、子域不放行、空集合 fail-closed、非 http(s) 拒绝）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  createDownloadHostAllowlist,
  DOWNLOAD_URL_POLICY_REASONS,
  downloadHostEntryFromUrl,
  evaluateDownloadUrlPolicy,
  formatHostEntry,
  parseDownloadHostEntry,
  parseDownloadHosts,
} from "./download-hosts.mjs";

describe("parseDownloadHosts（env 值切分）", () => {
  it("逗号分隔、去空白、丢弃空项", () => {
    assert.deepEqual(parseDownloadHosts(" a.example.com , b.example.com:9080 ,, "), [
      "a.example.com",
      "b.example.com:9080",
    ]);
  });

  it("非字符串按空集合处理", () => {
    assert.deepEqual(parseDownloadHosts(undefined), []);
    assert.deepEqual(parseDownloadHosts(null), []);
    assert.deepEqual(parseDownloadHosts(42), []);
  });
});

describe("parseDownloadHostEntry（白名单条目）", () => {
  it("域名 / host:port / 完整 origin 都归一为 host 与 port", () => {
    assert.deepEqual(parseDownloadHostEntry("download.example.com"), {
      host: "download.example.com",
      port: "",
    });
    assert.deepEqual(parseDownloadHostEntry("download.example.com:9080"), {
      host: "download.example.com",
      port: "9080",
    });
    assert.deepEqual(parseDownloadHostEntry("https://download.example.com:8443"), {
      host: "download.example.com",
      port: "8443",
    });
  });

  it("大小写与末尾的点归一（DNS 视为同一主机）", () => {
    assert.deepEqual(parseDownloadHostEntry("DOWNLOAD.Example.COM."), {
      host: "download.example.com",
      port: "",
    });
  });

  it("IPv6 字面量保持 URL 的方括号形态", () => {
    assert.deepEqual(parseDownloadHostEntry("[::1]:9080"), { host: "[::1]", port: "9080" });
  });

  it("带路径 / 查询 / 凭证 / 通配符的条目判非法（跳过，不做推断）", () => {
    for (const raw of [
      "download.example.com/path",
      "download.example.com?x=1",
      "https://user:pass@download.example.com",
      "*.example.com",
      "file://download.example.com",
      "",
      "   ",
      null,
    ]) {
      assert.equal(parseDownloadHostEntry(raw), null, `${String(raw)} 应判非法`);
    }
  });
});

describe("downloadHostEntryFromUrl（下载地址）", () => {
  it("取 http(s) URL 的 hostname 与端口（凭证不参与判定）", () => {
    assert.deepEqual(downloadHostEntryFromUrl("http://user:pass@allowed.example.com:9080/pkg.deb?token=1"), {
      host: "allowed.example.com",
      port: "9080",
    });
    assert.deepEqual(downloadHostEntryFromUrl("https://allowed.example.com/pkg.deb"), {
      host: "allowed.example.com",
      port: "",
    });
  });

  it("非绝对 http(s) URL 返回 null", () => {
    for (const raw of ["/relative/pkg.deb", "ftp://allowed.example.com/pkg.deb", "not a url", "", null]) {
      assert.equal(downloadHostEntryFromUrl(raw), null, `${String(raw)} 应判非法`);
    }
  });
});

describe("createDownloadHostAllowlist（允许集合）", () => {
  it("更新接口主机（同源）自动放行，并合并预设清单", () => {
    const allowlist = createDownloadHostAllowlist({
      endpointUrls: [
        "http://gw.example.com:9070/ota/management/api/v1/app",
        "",
        null,
        "http://gw.example.com:9070/ota/management/api/v1/webversion/client/getdownurl",
      ],
      hosts: ["download.example.com", "172.21.157.200:9080"],
    });
    assert.deepEqual(allowlist.map(formatHostEntry), [
      "gw.example.com:9070",
      "download.example.com",
      "172.21.157.200:9080",
    ]);
  });

  it("非法条目跳过，重复主机合并为一条", () => {
    const allowlist = createDownloadHostAllowlist({
      endpointUrls: ["http://gw.example.com/ota"],
      hosts: ["gw.example.com", "*.example.com", "download.example.com"],
    });
    assert.deepEqual(allowlist.map(formatHostEntry), ["gw.example.com", "download.example.com"]);
  });
});

describe("evaluateDownloadUrlPolicy（判定）", () => {
  const allowlist = createDownloadHostAllowlist({
    endpointUrls: ["http://gw.example.com:9070/ota"],
    hosts: ["download.example.com"],
  });

  it("同源与预设主机放行", () => {
    for (const url of [
      "http://gw.example.com:9070/ota/management/api/v1/app/download?userId=U1",
      "http://download.example.com/pkg.deb",
      "https://download.example.com:8443/pkg.deb",
      "http://download.example.com.:9080/pkg.deb",
    ]) {
      const result = evaluateDownloadUrlPolicy(url, allowlist);
      assert.equal(result.ok, true, `${url} 应放行`);
      assert.equal(result.reason, null);
    }
  });

  it("不在允许集合的主机拒绝（子域不自动放行）", () => {
    for (const url of [
      "http://evil.example.com/pkg.deb",
      "http://download.example.com.evil.com/pkg.deb",
      "http://sub.download.example.com/pkg.deb",
      "http://172.21.157.200:9080/pkg.deb",
    ]) {
      const result = evaluateDownloadUrlPolicy(url, allowlist);
      assert.equal(result.ok, false, `${url} 应拒绝`);
      assert.equal(result.reason, DOWNLOAD_URL_POLICY_REASONS.HOST_NOT_ALLOWED);
      assert.match(result.detail ?? "", /is not in the allowlist/);
    }
  });

  it("条目带端口时端口必须一致；不带端口时不限端口", () => {
    const withPort = createDownloadHostAllowlist({ hosts: ["download.example.com:9080"] });
    assert.equal(evaluateDownloadUrlPolicy("http://download.example.com:9080/pkg", withPort).ok, true);
    assert.equal(evaluateDownloadUrlPolicy("http://download.example.com:9090/pkg", withPort).ok, false);
    assert.equal(evaluateDownloadUrlPolicy("http://download.example.com/pkg", withPort).ok, false);
  });

  it("空允许集合 fail-closed（拒绝全部下载地址）", () => {
    const result = evaluateDownloadUrlPolicy("http://gw.example.com/pkg.deb", []);
    assert.equal(result.ok, false);
    assert.equal(result.reason, DOWNLOAD_URL_POLICY_REASONS.HOST_NOT_ALLOWED);
  });

  it("非法下载地址单独判 invalid-download-url", () => {
    const result = evaluateDownloadUrlPolicy("not a url", allowlist);
    assert.equal(result.ok, false);
    assert.equal(result.reason, DOWNLOAD_URL_POLICY_REASONS.INVALID_URL);
  });
});
