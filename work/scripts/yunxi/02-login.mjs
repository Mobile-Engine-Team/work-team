// 02 - 短信验证码登录 POST /mwweb/auth/login/authCode
// 交互式：提示输入 01 发出、手机收到的短信验证码。
// 成功后把 { token, user } 写入 tmp/yunxi-session.json，供 03-07 使用。
// 用法：node scripts/yunxi/02-login.mjs
import { createInterface } from "node:readline/promises";
import { loadSession, maskToken, post, printKv, printResult, saveSession } from "./lib.mjs";

const PATH = "/mwweb/auth/login/authCode";

const { authCodeState } = loadSession();
if (!authCodeState?.state) {
  console.error("FAIL: tmp/yunxi-session.json 里没有 authCodeState，请先跑 01-getauthcode.mjs");
  process.exit(1);
}
console.log(`phone=${authCodeState.phone}  state=${String(authCodeState.state).slice(0, 20)}... (来自 01，${authCodeState.savedAt})`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const captcha = (await rl.question("请输入收到的短信验证码: ")).trim();
rl.close();
if (!captcha) {
  console.error("FAIL: 验证码为空");
  process.exit(1);
}

const res = await post(PATH, { phoneNumber: authCodeState.phone, captcha, state: authCodeState.state });
const code = printResult("login/authCode", res);
if (code !== 200) {
  console.log("提示：验证码错误/过期会失败；state 一次性，失败后需重跑 01 重新获取");
  process.exit(1);
}

const { token, user } = res.json.data;
console.log(`     token: ${maskToken(token)}`);
printKv(user, ["id", "userName", "realName", "phoneNumber", "orgName", "roleNames"]);
saveSession({ token, user, savedAt: new Date().toISOString() });
console.log("token 已写入 tmp/yunxi-session.json，可继续跑 03-07");
