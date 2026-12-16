// 06 - OAuth2 授权码流程 GET /mw/auth/oauth2/authorize + POST /mw/auth/oauth2/token
// 两种模式：
//   无头模式（推荐，UAT 实测可用）：node scripts/yunxi/06-authorize.mjs --headless
//     用 02-login 拿到的 JWT 作 Bearer 直接调 authorize —— 服务端识别登录态后
//     立即 302 回 code，无需浏览器。（Cookie: congress=<jwt> 同样有效。）
//   浏览器模式（默认）：node scripts/yunxi/06-authorize.mjs
//     拼 authorize URL → 本地 1456 监听 → xdg-open → 等用户在浏览器完成登录。
// 环境变量：OIDC_CLIENT_ID（默认 1270491160187502592）、OIDC_CLIENT_SECRET（可选）、
//           OIDC_REDIRECT_URI（默认 http://127.0.0.1:1456/callback）
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { apiUrl, get, loadSession, maskToken, postForm, printKv, printResult, saveSession } from "./lib.mjs";

const HEADLESS = process.argv.includes("--headless");

const CLIENT_ID = process.env.OIDC_CLIENT_ID || "1270491160187502592";
const CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET || "";
const REDIRECT_URI = process.env.OIDC_REDIRECT_URI || "http://127.0.0.1:1456/callback";
const TIMEOUT_MS = 3 * 60 * 1000;

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const codeVerifier = b64url(randomBytes(32));
const codeChallenge = b64url(createHash("sha256").update(codeVerifier).digest());
const state = b64url(randomBytes(16));
const nonce = b64url(randomBytes(16));

const authorizeUrl =
  apiUrl("/mw/auth/oauth2/authorize") +
  "?" +
  new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email phone",
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "s256",
  });

console.log("authorize URL（如浏览器没自动打开，手工复制到已登录统一认证的浏览器）:");
console.log(`  ${authorizeUrl}\n`);

// 无头模式：Bearer JWT 直接调 authorize，服务端 302 直接带 code，无需浏览器/监听
let code;
if (HEADLESS) {
  const { token } = loadSession();
  if (!token) {
    console.error("FAIL: --headless 需要 tmp/yunxi-session.json 里有 token，请先跑 01 → 02");
    process.exit(1);
  }
  const res = await get("/mw/auth/oauth2/authorize", {
    token,
    query: {
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email phone",
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "s256",
    },
  });
  const loc = res.location ?? "";
  const u = loc ? new URL(loc) : null;
  if (res.httpStatus !== 302 || !u?.searchParams.get("code")) {
    console.log(`FAIL: authorize 未返回 code（http=${res.httpStatus} -> ${loc.slice(0, 120)}）`);
    process.exit(1);
  }
  if (u.searchParams.get("state") !== state) {
    console.log("FAIL: state 不一致");
    process.exit(1);
  }
  code = u.searchParams.get("code");
} else {
// 起本地回调监听
const callbackUrl = new URL(REDIRECT_URI);
const port = Number(callbackUrl.port || 80);
const cbPath = callbackUrl.pathname;

code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const u = new URL(req.url, REDIRECT_URI);
    if (u.pathname !== cbPath) {
      res.writeHead(404).end("not found");
      return;
    }
    const c = u.searchParams.get("code");
    const s = u.searchParams.get("state");
    if (!c) {
      res.writeHead(400).end("missing code");
      return;
    }
    if (s !== state) {
      res.writeHead(400).end("state mismatch");
      reject(new Error(`state 不一致: 期望 ${state.slice(0, 12)}... 实收 ${String(s).slice(0, 12)}...`));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h3>授权成功，可以关闭本页，回到终端查看结果。</h3>");
    resolve(c);
  });
  server.on("error", (e) => reject(new Error(`本地端口 ${port} 监听失败: ${e.message}`)));
  server.listen(port, "0.0.0.0", () => console.log(`本地回调监听中: ${REDIRECT_URI}（timeout 3 分钟）`));
  const done = (fn, v) => {
    clearTimeout(timer);
    server.close();
    fn(v);
  };
  const timer = setTimeout(() => done(reject, new Error("3 分钟超时，未收到回调")), TIMEOUT_MS);
  // 包一层确保关闭 server
  const origResolve = resolve;
  resolve = (v) => done(origResolve, v);
  const origReject = reject;
  reject = (e) => done(origReject, e);
  // 尝试自动打开浏览器（失败不致命）
  execFile("xdg-open", [authorizeUrl], (err) => {
    if (err) console.log(`xdg-open 不可用（${err.code || err.message}），请手工打开上面的 URL`);
  });
}).catch((e) => {
  console.log(`FAIL: ${e.message}`);
  process.exit(1);
});
}

console.log(`拿到授权码 code=${code.slice(0, 20)}... (len=${code.length})`);

// 换 token
const form = {
  grant_type: "authorization_code",
  client_id: CLIENT_ID,
  code,
  redirect_uri: REDIRECT_URI,
  code_verifier: codeVerifier,
};
if (CLIENT_SECRET) form.client_secret = CLIENT_SECRET;
const res = await postForm("/mw/auth/oauth2/token", form);
const rc = printResult("POST /mw/auth/oauth2/token", res);
if (rc === 200) {
  const d = res.json.data;
  console.log(`     access_token: ${maskToken(d.access_token)}`);
  printKv(d, ["token_type", "expires_in", "scope"]);
  console.log(`     refresh_token: ${maskToken(d.refresh_token)}`);
  saveSession({ oauth2: { accessToken: d.access_token, refreshToken: d.refresh_token, expiresIn: d.expires_in, savedAt: new Date().toISOString() } });
  console.log("oauth2 token 已写入 tmp/yunxi-session.json");
  console.log("提示：grant_type=refresh_token 实测可用，但服务端校验有怪癖——必须同时带上 code 和 code_verifier 参数（值不校验，可填任意非空）");
}
process.exit(rc === 200 ? 0 : 1);
