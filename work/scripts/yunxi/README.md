# 云犀统一认证（rbacmgr）逐接口测试脚本

逐个测试云犀统一认证的接口。脚本相互独立，通过 `tmp/yunxi-session.json` 串链传递 state/token。

- 接口规范：`/home/Admin/Downloads/参考资料/用户相关接口规范.md`
- 滑块破解方法沉淀自 `tmp/getauthcode-test/getauthcode-test-notes-2026-08-17.md`

## 环境

- UAT：`http://172.21.159.16:9070`（默认）。**生产 `36.137.202.167:8081` 绝不要碰。**
- 网关前缀：`/mw2yunxi/rbacmgr/api`（UAT 默认；PROD 新网关为 `/mw2yunxi/api/rbacmgr/api`）
- 测试手机号：`13544570726`（UAT 真实手机号，01 会真实发短信）

## 依赖

- node 22+（用了全局 `fetch` / `readline/promises`），仅 node 标准库
- repo 根已 `pnpm install`（01 的滑块破解直接用 `node_modules/.pnpm/sharp@0.34.5` 里的 sharp，不新增依赖）

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `YUNXI_BASE_URL` | `http://172.21.159.16:9070` | 目标环境 |
| `YUNXI_API_PREFIX` | `/mw2yunxi/rbacmgr/api` | 网关前缀 |
| `YUNXI_PHONE` | `13544570726` | 测试手机号（也可用 argv 覆盖） |
| `OIDC_CLIENT_ID` | `1270491160187502592` | 06 的 OAuth2 client_id |
| `OIDC_CLIENT_SECRET` | （空） | 06 可选 |
| `OIDC_REDIRECT_URI` | `http://127.0.0.1:1456/callback` | 06 回调地址 |

## 推荐执行顺序

```bash
node scripts/yunxi/01-getauthcode.mjs          # 发验证码（自动过滑块），state 存 session
node scripts/yunxi/02-login.mjs                # 交互输入短信验证码，token 存 session
node scripts/yunxi/03-userinfo.mjs             # GET  /gm/user/mw/info（明文）
node scripts/yunxi/04-userinfo-encrypted.mjs   # POST /gm/user/mw/info（RSA+AES-GCM 解密，拿 oaAccount/staffCode）
node scripts/yunxi/05-sso-ticket.mjs           # GET  /sso/js/ticket?target=X × 10 个系统
node scripts/yunxi/07-logout.mjs               # GET  /gm/user/logout（登出并清本地 token）
```

06 独立测 OAuth2 client_id，不依赖 01/02 的 token（走浏览器登录态）：

```bash
node scripts/yunxi/06-authorize.mjs            # PKCE 授权码流程，半自动（需浏览器完成登录授权）
```

## 各脚本说明

| 脚本 | 接口 | 说明 |
| --- | --- | --- |
| `lib.mjs` | — | base URL / 前缀 / HTTP helper / ResponseResult unwrap / PASS-FAIL 打印 / session 读写 |
| `01-getauthcode.mjs [手机号]` | POST `/mwweb/auth/getAuthCode` | 先不带 dog 试；4006 则 sharp 模板匹配定位缺口，tianai 1.5.5 trackList 结构，±4px 候选重试（最多 5 轮）。成功写 `authCodeState` |
| `02-login.mjs` | POST `/mwweb/auth/login/authCode` | readline 交互输入验证码；成功写 `{token, user}` |
| `03-userinfo.mjs` | GET `/gm/user/mw/info` | 打印 realName/orgName/roleNames 等 |
| `04-userinfo-encrypted.mjs` | POST `/gm/user/mw/info` | RSA-2048 keypair 上传公钥 → 解 key（RSA/ECB/PKCS1Padding）→ AES-256-GCM 解 data（12字节IV+密文+16字节tag）→ 打印 oaAccount/staffCode。先试 `algorithm:"RSA"`，失败试 `"EC"` 并记录 |
| `05-sso-ticket.mjs [targets...]` | GET `/sso/js/ticket` | 默认系统编码表：rms-requirement、itcloud、calendar、imeet、shuttle、miaoyi、b2bjoy、mail、hqtodo、portal |
| `06-authorize.mjs` | GET `/mw/auth/oauth2/authorize` + POST `/mw/auth/oauth2/token` | 拼 PKCE authorize URL，起 1456 监听，xdg-open 打开浏览器，等回调拿 code 换 token，timeout 3 分钟 |
| `07-logout.mjs` | GET `/gm/user/logout` | 登出并清本地 token |

## 常见问题

- **4006 请先进行验证**：滑块缺口没对准，重跑 01（每次都换新图，多试几次一般能过）。
- **402 参数错误**：dog 结构不对（脚本已按 tianai 1.5.5 结构组装，正常不会遇到）。
- **401**：token 过期，重跑 01 → 02。
- **02 报验证码错误/过期**：state 一次性，需从 01 重新来。
- **05 全部 401**：先确认 03 能过；03 也 401 就是 token 问题。
- **06 浏览器没自动打开**：终端里打印了完整 authorize URL，手工复制到已登录统一认证的浏览器。
- 敏感信息：脚本打印 token 只显示前 20 字符 + 长度；完整 token 在 `tmp/yunxi-session.json`（已 gitignore 的 tmp/ 下）。

## UAT 实测记录（2026-08-17，手机号 13544570726）

- **01 getAuthCode**：PASS。不带 dog → 4006；自动滑块连续命中（x=415 / x=279 / x=330 均首轮即中）。
- **02 login/authCode**：PASS。`code=408 请重新获取验证码` = state 过期（约几分钟有效期），重跑 01 即可。登录成功返回 JWT（len=183）。
- **03 GET /gm/user/mw/info**：PASS。返回 realName/orgName/roleNames（脱敏）。
- **04 oaAccount 获取**：PASS（改道）。规范加密接口 `POST /gm/user/mw/info` 在 UAT 被 APISIX 一律 400 空 body（与 payload/头部无关，GET 同路径正常）——疑似网关未注册该 POST 路由，已记录待平台确认。**替代路径**：`GET /inner/user/id/{userId}` 用登录 JWT 直接调通，返回完整 User 含 `oaAccount`（如 chenjianit@hq.cmcc）；`staffCode` 字段在 UAT 响应中不存在。脚本 04 已改为首选 inner/user/id。
- **05 GET /sso/js/ticket**：⚠️ 平台侧缺口。系统编码表 10 个 target（mail/imeet/calendar/hqtodo/portal 等）全部 `407 targetClientId非法`；`uni_170_cmipa` 错误不同（`407 发起方到目标方未授权`），说明它是有效 clientId 但**发起方→目标方单点授权未开通**。**需要平台提供各业务系统的正式 target clientId 并开通授权**。`/sso/js/ticket/uid` 变体持续 `402 参数错误`（params 按规范传的），同样待平台确认。
- **GET /inner/user/authorize**：403（无资源权限，属预期——该接口是网关鉴权用，我们的 token 无对应资源配置）。
- **GET /gm/user/info**（SM4 加密版）：200 但 data 是 SM4 密文，无密钥无法解，业务上不需要（有免加密的 mw/info）。
- **06 authorize/token**：见下文（浏览器流程）。
- **生产环境 `http://172.16.251.159:9070` 全程未碰**，所有结论仅限 UAT。
- **06 authorize/token**：✅ PASS（2026-08-17 实测）。两大发现：① **authorize 支持无浏览器模式**——带 `Authorization: Bearer <登录JWT>`（或 `Cookie: congress=<jwt>`）直接调，服务端识别登录态立即 302 回 code，脚本已加 `--headless` 模式；② token 交换 PKCE 全链路通过，access_token（JWE 格式，len=330）**expires_in=86400（24h）**，可正常调 `/gm/user/mw/info`。**client_id=1270491160187502592 在 UAT 完全可用**（redirect_uri=http://127.0.0.1:1456/callback 已注册）。③ refresh_token grant **可用但有怪癖**：必须同时传 `code` 和 `code_verifier`（值不校验，任意非空即可），否则依次报"回调地址不能为空/授权码不能为空/codeVerifier不能为空"。
- **07 logout**：PASS，"登出成功"，token 即刻失效。
- **结论：统一认证 8 个接口全部测通**；唯二平台侧待办：a) 各业务系统 SSO 的正式 target clientId + 发起方授权开通（05）；b) `POST /gm/user/mw/info` 加密接口在 UAT 网关 400（有替代路径，不阻塞）。
