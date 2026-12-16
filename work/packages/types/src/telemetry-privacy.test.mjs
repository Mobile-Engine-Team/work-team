import assert from "node:assert/strict";
import test from "node:test";
import { redactTelemetryText, redactTelemetryValue, telemetryIdentity } from "./telemetry-privacy.mjs";

test("手机号、邮箱和银行卡号覆盖文本、数字、嵌套数组与对象键，原对象不变", () => {
  const input = { "alice@example.com": [13812345678, { text: "138-1234-5678 / 6222 0212 3456 7890" }] };
  assert.deepEqual(redactTelemetryValue(input), {
    "[邮箱已脱敏]": ["138****5678", { text: "138****5678 / [银行卡号已脱敏]" }],
  });
  assert.equal(input["alice@example.com"][0], 13812345678);
  for (const phone of ["13812345678", "+86 138 1234 5678", "8613812345678", "008613812345678"]) {
    assert.equal(redactTelemetryText(`电话：${phone}。`), "电话：138****5678。");
  }
  assert.equal(redactTelemetryText("邮箱：a+b@example.com，卡号：4111111111111111"),
    "邮箱：[邮箱已脱敏]，卡号：[银行卡号已脱敏]");
  assert.equal(redactTelemetryText("trace=abcdef12345678901234567890123456 msg_13812345678"),
    "trace=abcdef12345678901234567890123456 msg_13812345678");
});

test("身份使用上报手机号，兼容账号手机号和已有掩码；不会用用户名补造手机号", () => {
  assert.deepEqual(telemetryIdentity({ username: " 张三 ", reportPhone: "+86 13812345678", phoneNumber: "13911112222" }),
    { "user.name": "张三", "user.phone": "138****5678" });
  assert.equal(telemetryIdentity({ phoneNumber: "13812345678" })["user.phone"], "138****5678");
  assert.equal(telemetryIdentity({ reportPhone: "188***8888" })["user.phone"], "188****8888");
  assert.deepEqual(telemetryIdentity({ username: "13812345678", phoneNumber: "unknown" }), { "user.name": "138****5678" });
  assert.deepEqual(telemetryIdentity(null), {});
});

test("邮箱被空白拆开时仍完整遮盖，JSON 消息属性保持可解析", () => {
  const content = "邮箱 mobileops-test\n@example.com，另一个 alice@\r\nexample.com";
  const redacted = "邮箱 [邮箱已脱敏]，另一个 [邮箱已脱敏]";
  assert.equal(redactTelemetryText(content), redacted);
  const messages = [{ role: "user", content }, { role: "user", content: "下一行\nalice@example.com" }];
  assert.deepEqual(JSON.parse(redactTelemetryText(JSON.stringify(messages))), [
    { role: "user", content: redacted }, { role: "user", content: "下一行\n[邮箱已脱敏]" },
  ]);
  assert.equal(messages[0].content, content);
  assert.equal(redactTelemetryText("{非 JSON，邮箱 alice@example.com"), "{非 JSON，邮箱 [邮箱已脱敏]");
});

test("循环日志可安全脱敏；重复引用不丢失内容", () => {
  const item = { phone: "13812345678" };
  const input = { a: item, b: item };
  input.self = input;
  assert.deepEqual(redactTelemetryValue(input), {
    a: { phone: "138****5678" }, b: { phone: "138****5678" }, self: "[循环引用]",
  });
});
