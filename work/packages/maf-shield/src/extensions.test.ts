import { describe, expect, test } from "bun:test";
import { ExtensionsKey, buildExtensions, buildUserCustomInfo } from "./extensions";

describe("buildUserCustomInfo", () => {
  test("IP 与 Username 齐全 → 完整 JSON", () => {
    expect(buildUserCustomInfo({ ip: "192.168.1.1", username: "demo_user" })).toBe(
      JSON.stringify({ IP: "192.168.1.1", Username: "demo_user" }),
    );
  });

  test("仅 Username → 只带 Username", () => {
    expect(buildUserCustomInfo({ username: "demo_user" })).toBe(JSON.stringify({ Username: "demo_user" }));
  });

  test("仅 IP → 只带 IP", () => {
    expect(buildUserCustomInfo({ ip: "10.0.0.8" })).toBe(JSON.stringify({ IP: "10.0.0.8" }));
  });

  test("两者皆空 → undefined（不传该字段）", () => {
    expect(buildUserCustomInfo({})).toBeUndefined();
    expect(buildUserCustomInfo({ ip: "", username: "  " })).toBeUndefined();
  });

  test("非法 IP 被丢弃、合法 Username 保留", () => {
    expect(buildUserCustomInfo({ ip: "999.1.2.3", username: "demo_user" })).toBe(
      JSON.stringify({ Username: "demo_user" }),
    );
    expect(buildUserCustomInfo({ ip: "not-an-ip" })).toBeUndefined();
  });

  test("IPv4 前导零非法（对齐 Go net.ParseIP）", () => {
    expect(buildUserCustomInfo({ ip: "010.0.0.1" })).toBeUndefined();
  });

  test("支持 IPv6（含 :: 压缩）", () => {
    expect(buildUserCustomInfo({ ip: "2001:db8::1" })).toBe(JSON.stringify({ IP: "2001:db8::1" }));
    expect(buildUserCustomInfo({ ip: "2001:0db8:0000:0000:0000:ff00:0042:8329" })).toBe(
      JSON.stringify({ IP: "2001:0db8:0000:0000:0000:ff00:0042:8329" }),
    );
  });

  test("Username ≥ 128 字节被丢弃", () => {
    const long127 = "a".repeat(127);
    expect(buildUserCustomInfo({ username: long127 })).toBe(JSON.stringify({ Username: long127 }));
    expect(buildUserCustomInfo({ username: "a".repeat(128) })).toBeUndefined();
    // 中文按 UTF-8 字节计（3 字节/字），43 字 = 129 字节超限。
    expect(buildUserCustomInfo({ username: "张".repeat(43) })).toBeUndefined();
    expect(buildUserCustomInfo({ username: "张".repeat(42) })).toBe(
      JSON.stringify({ Username: "张".repeat(42) }),
    );
  });
});

describe("buildExtensions", () => {
  test("全字段组装，wire key 为 snake_case", () => {
    expect(
      buildExtensions({ sessionId: "session001", runId: "run003", ip: "192.168.1.1", username: "demo_user" }),
    ).toEqual({
      [ExtensionsKey.SESSION_ID]: "session001",
      [ExtensionsKey.RUN_ID]: "run003",
      [ExtensionsKey.USER_CUSTOM_INFO]: JSON.stringify({ IP: "192.168.1.1", Username: "demo_user" }),
    });
  });

  test("仅会话追踪（无用户自定义信息）", () => {
    expect(buildExtensions({ sessionId: "session001", runId: "run003" })).toEqual({
      [ExtensionsKey.SESSION_ID]: "session001",
      [ExtensionsKey.RUN_ID]: "run003",
    });
  });

  test("仅用户自定义信息（无 session/run）", () => {
    expect(buildExtensions({ ip: "10.0.0.8", username: "demo_user" })).toEqual({
      [ExtensionsKey.USER_CUSTOM_INFO]: JSON.stringify({ IP: "10.0.0.8", Username: "demo_user" }),
    });
  });

  test("全部为空 → undefined（请求不带 Extensions）", () => {
    expect(buildExtensions({})).toBeUndefined();
    expect(buildExtensions({ sessionId: " ", runId: "", ip: "bad", username: "" })).toBeUndefined();
  });
});
