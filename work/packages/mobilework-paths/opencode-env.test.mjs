import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyOpencodeLoopbackNoProxyEnv } from "./opencode-env.mjs";

describe("applyOpencodeLoopbackNoProxyEnv", () => {
  it("adds the IPv4 loopback bypass when no proxy bypass exists", () => {
    const env = {};
    assert.equal(applyOpencodeLoopbackNoProxyEnv(env), env);
    assert.equal(env.no_proxy, "127.0.0.1");
    assert.equal(env.NO_PROXY, "127.0.0.1");
  });

  it("preserves semicolon syntax and appends a comma-delimited loopback", () => {
    const env = {
      no_proxy: "10.*;172.*;.gmcc.net",
      NO_PROXY: "localhost;::1",
      http_proxy: "http://proxy.example.test:8081",
    };

    applyOpencodeLoopbackNoProxyEnv(env);

    assert.equal(env.no_proxy, "10.*;172.*;.gmcc.net,127.0.0.1");
    assert.equal(env.NO_PROXY, "localhost;::1,127.0.0.1");
    assert.equal(env.http_proxy, "http://proxy.example.test:8081");
  });

  it("copies the available casing without rewriting its original value", () => {
    const env = { NO_PROXY: "localhost;10.*" };

    applyOpencodeLoopbackNoProxyEnv(env);

    assert.equal(env.no_proxy, "localhost;10.*,127.0.0.1");
    assert.equal(env.NO_PROXY, "localhost;10.*,127.0.0.1");
  });

  it("does not duplicate an existing comma-delimited loopback entry", () => {
    const env = {
      no_proxy: "localhost, 127.0.0.1,::1",
      NO_PROXY: "127.0.0.1",
    };

    applyOpencodeLoopbackNoProxyEnv(env);
    applyOpencodeLoopbackNoProxyEnv(env);

    assert.equal(env.no_proxy, "localhost, 127.0.0.1,::1");
    assert.equal(env.NO_PROXY, "127.0.0.1");
  });

  it("still appends a valid entry when loopback only appears inside a semicolon list", () => {
    const env = { no_proxy: "localhost;127.0.0.1;::1" };

    applyOpencodeLoopbackNoProxyEnv(env);

    assert.equal(env.no_proxy, "localhost;127.0.0.1;::1,127.0.0.1");
    assert.equal(env.NO_PROXY, "localhost;127.0.0.1;::1,127.0.0.1");
  });
});
