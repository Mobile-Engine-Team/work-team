// 04 - 业务单点身份信息（oaAccount / staffCode）获取验证
// 首选路径（UAT 实测可用）：GET /inner/user/id/{userId} —— 用登录 JWT 直接拿完整 User，
// 响应里带 oaAccount（staffCode 字段 UAT 响应中不存在）。
// 规范中的加密接口 POST /gm/user/mw/info 在 UAT 被 APISIX 一律拒绝（400 空 body，
// 与 payload/头部无关，疑似网关注册问题），脚本末尾仍保留一次尝试作为记录。
// 用法：node scripts/yunxi/04-userinfo-encrypted.mjs
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { get, loadSession, post, printKv, printResult, requireToken } from "./lib.mjs";

const token = requireToken();
const { user } = loadSession();
const userId = user?.id;
if (!userId) {
  console.error("FAIL: tmp/yunxi-session.json 里没有 user.id，请先跑 02-login.mjs");
  process.exit(1);
}

// 1) 实测可用路径：inner/user/id/{userId}
const res = await get(`/inner/user/id/${userId}`, { token });
const code = printResult(`GET /inner/user/id/${userId}`, res);
if (code !== 200) process.exit(1);

const d = res.json.data ?? {};
printKv(d, ["id", "realName", "userName", "orgName", "oaAccount", "oaAccountList", "roleNames", "postNames"]);
if (!d.oaAccount) {
  console.log("WARN: 响应里没有 oaAccount，业务单点身份信息缺失");
  process.exit(1);
}
console.log(`oaAccount 获取成功: ${d.oaAccount}（staffCode 字段 UAT 响应中不存在，单点 uid 接口用的是 oaAccount/deputyAccountNumber）`);

// 2) 规范路径 POST /gm/user/mw/info（UAT 现状：APISIX 400 空 body，保留尝试作为记录）
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicKeyB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const res2 = await post("/gm/user/mw/info", { algorithm: "RSA", publicKey: publicKeyB64 }, { token });
const code2 = printResult("POST /gm/user/mw/info (algorithm=RSA, 规范加密路径)", res2);
if (code2 === 200) {
  try {
    const aesKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(res2.json.data.key, "base64"),
    );
    const blob = Buffer.from(res2.json.data.data, "base64");
    const decipher = createDecipheriv("aes-256-gcm", aesKey, blob.subarray(0, 12));
    decipher.setAuthTag(blob.subarray(blob.length - 16));
    const plain = Buffer.concat([decipher.update(blob.subarray(12, blob.length - 16)), decipher.final()]);
    const u = JSON.parse(plain.toString("utf8"));
    console.log("PASS 加密路径解密成功：");
    printKv(u, ["id", "realName", "oaAccount", "staffCode"]);
  } catch (e) {
    console.log(`FAIL 解密失败: ${e.message}（布局可能不是 12字节IV+密文+16字节tag）`);
  }
} else {
  console.log("提示：该接口在 UAT 网关持续 400 空 body（与 payload 无关），已用 inner/user/id 替代拿到 oaAccount；如需 staffCode 或该接口本身，找统一认证平台确认网关注册情况");
}
