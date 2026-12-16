// 07 - 用户登出 GET /gm/user/logout
// 登出后 token 失效，tmp/yunxi-session.json 里的 token 一并清除。
// 用法：node scripts/yunxi/07-logout.mjs
import { get, printResult, requireToken, saveSession } from "./lib.mjs";

const token = requireToken();
const res = await get("/gm/user/logout", { token });
const code = printResult("GET /gm/user/logout", res, [["data", res.json?.data]]);
if (code === 200) {
  saveSession({ token: null, user: null, savedAt: new Date().toISOString() });
  console.log("本地 session 的 token 已清除，重新登录请跑 01 → 02");
}
process.exit(code === 200 ? 0 : 1);
