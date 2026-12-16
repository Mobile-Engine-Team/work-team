// 03 - 当前登录用户信息（无敏感信息） GET /gm/user/mw/info
// 用法：node scripts/yunxi/03-userinfo.mjs
import { get, printKv, printResult, requireToken } from "./lib.mjs";

const token = requireToken();
const res = await get("/gm/user/mw/info", { token });
const code = printResult("GET /gm/user/mw/info", res);
if (code === 200) {
  printKv(res.json.data, [
    "id",
    "realName",
    "userName",
    "orgId",
    "orgName",
    "phoneNumber",
    "email",
    "roleNames",
    "manufacturerName",
    "digitalEmployeeDid",
  ]);
}
process.exit(code === 200 ? 0 : 1);
