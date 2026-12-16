# MobileWork 自主多用户协作 —— 部署文档

本文档面向把 **MobileWork(OpenWork 白标分支)+ wasteland + GitLab** 的「多用户项目协作 / 全自动智能体协作」整套系统部署到一个可用环境。读完即可让 A/B/C 三个用户完成：注册 → 建项目 → 邀请 → 接受 → A 输入总任务 → 拆解专家自动发子任务 → B/C 的智能体自动完成 → A 的合并专家自动汇总。

---

## 0. 架构总览

```
                    ┌────────────────────────────────────────────┐
                    │                 服务器侧                     │
                    │                                              │
   ┌─────────┐      │   ┌──────────────┐      ┌────────────────┐  │
   │ GitLab  │◀─────┼──▶│  python-auth │      │   GitLab 实例   │  │
   │ 管理员   │ REST │   │ (FastAPI)    │─────▶│  (http, git 存储)│  │
   │  token  │      │   │ 账号/令牌开通  │ 管理 │  group=ORG      │  │
   └─────────┘      │   │ 邀请/worker   │ 员API └────────────────┘  │
                    │   └──────┬───────┘                            │
                    └──────────┼───────────────────────────────────┘
                               │ HTTP (注册/登录/邀请/worker 令牌)
            ┌──────────────────┼──────────────────┐
            ▼                  ▼                  ▼
     ┌────────────┐    ┌────────────┐     ┌────────────┐
     │ A 的机器    │    │ B 的机器    │     │ C 的机器    │
     │ MobileWork │    │ MobileWork │     │ MobileWork │
     │ 桌面应用    │    │ 桌面应用    │     │ 桌面应用    │
     │ + wl + dolt│    │ + wl + dolt│     │ + wl + dolt│
     │ + git      │    │ + git      │     │ + git      │
     └─────┬──────┘    └─────┬──────┘     └─────┬──────┘
           └─────────────────┴──────── git/dolt over HTTP ──────▶ GitLab
```

**组件职责：**

| 组件 | 作用 | 部署位置 |
|---|---|---|
| **GitLab 实例** | git 存储后端：每个项目=一个仓库，存 dolt 数据(refs/dolt/*) + 任务产出文件(main 分支 tasks/)。group=`GITLAB_ORG` | 服务器(一台，http 可达) |
| **python-auth** | 注册/登录时用管理员 token 自动开通 GitLab 账号+令牌；邀请;签发长期 **worker 令牌** | 服务器(一台，可与 GitLab 同机) |
| **MobileWork 桌面应用** | 实际任务执行 + 协作 UI + 自主控制器(拆解/执行/合并) | **每个用户**各一台 |
| **wl** (wasteland) | 任务流转编排(open→claimed→in_review→completed)，dolt-backed | 随桌面应用打包，每台机器 |
| **dolt / git** | wl 的底层依赖(数据版本 + git 传输) | **每台机器需预装** |

**关键事实**
- 协作走 wasteland「wild-west + `wl join --direct`」模型，**不需要 glab**，从不调 GitLab API；dolt 推送/克隆所需 git 凭据由令牌在运行时注入。
- 身份映射：**MobileWork 用户名 == GitLab 用户名**。
- 当前 GitLab 仅按 **http** 对接(裸主机名按 http 处理)。明文传输，**生产务必放在 VPN / 内网 / IP 白名单之后**。

---

## 1. 准备 GitLab

1. 部署一个 GitLab 实例(自建 CE/EE 均可，或已有实例)，确保各用户机器能通过 **http** 访问，例如 `http://192.168.1.10:8080`。
2. 生成一个 **管理员 Personal Access Token**(scope: `api`)——python-auth 用它创建用户、签发令牌、加 group 成员、并(可选)创建 group。记为 `GITLAB_ADMIN_TOKEN`。
3. 用管理员账号创建一个 **group**(namespace)作为所有协作项目的归属，其 **path** 记为 `GITLAB_ORG`(例：`mobilework`)。见 §1.1。
4. (可选)确认 GitLab 密码策略：python-auth 自动为新用户生成满足策略的随机密码(≥1 大写/小写/数字/符号、长度 24)，无需额外配置。

> **为何 group 级 Maintainer(40)**：用户用**自己的**令牌建项目仓库、推送 main，需要在 group 内有建项目+推送权限。`GITLAB_GROUP_ACCESS_LEVEL=40`(默认)即可；30(Developer)也能推非保护 main。

### 1.1 用管理员账号创建 group(namespace)

这个 group 是所有协作项目仓库的归属容器；`GITLAB_ORG` 必须等于它的 **path**(URL 中那段)，不是显示名。三种方式任选其一。

> **关键约束**
> - `GITLAB_ORG` = group 的 **path**(如 `mobilework`)，**区分大小写**，python-auth 按 `path`/`full_path` **精确匹配**(不会模糊取第一个)，填错会导致「入组」静默跳过、用户拿不到建仓权限。
> - 用 **顶层 group**(无父级)，path 全局唯一。
> - `project_creation_level` 用默认(Maintainer 可建项目)即可——python-auth 把用户加成 Maintainer(40)，正好能在组内建仓。

**方式 A — Web UI(最简单)**

1. 管理员登录 → 左上 **➕ → New group → Create group**。
2. 填写：
   - **Group name**：显示名，随意，例 `MobileWork`。
   - **Group URL / path**：`mobilework` ← **这一段就是 `GITLAB_ORG`**。
   - **Visibility**：选 **Private**(推荐；项目仓库默认也建为 private)。
3. **Create group**。建成后地址形如 `http://<gitlab>/mobilework`，path 即 `mobilework`。

**方式 B — 管理员 token 调 API(可脚本化/和部署一起跑)**

```bash
# 用与 python-auth 相同的 GITLAB_HOST / GITLAB_ADMIN_TOKEN
GITLAB_HOST=http://192.168.1.10:8080
GITLAB_ADMIN_TOKEN=glpat-xxxxxxxxxxxxxxxx
ORG=mobilework

curl -s -X POST "$GITLAB_HOST/api/v4/groups" \
  -H "PRIVATE-TOKEN: $GITLAB_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"MobileWork\",\"path\":\"$ORG\",\"visibility\":\"private\"}"
# 成功返回含 "id"、"path":"mobilework"、"full_path":"mobilework"
```

幂等校验(group 是否已存在，按 path 精确取)：
```bash
curl -s "$GITLAB_HOST/api/v4/groups/$ORG" \
  -H "PRIVATE-TOKEN: $GITLAB_ADMIN_TOKEN" | grep -E '"id"|"full_path"'
```

**方式 C — gitlab-rails / GitLab CLI(在 GitLab 主机上)**

```bash
# 自建实例可在 GitLab 主机执行：
sudo gitlab-rails runner "Groups::CreateService.new(User.find_by(username:'root'), name:'MobileWork', path:'mobilework', visibility_level:0).execute"
# 或装了 glab：glab api -X POST groups -f name=MobileWork -f path=mobilework -f visibility=private
```

**创建后自检**(确保 `GITLAB_ORG` 填对)：
```bash
# 下面这条能返回该 group 即 path 正确；404 说明 GITLAB_ORG 与 path 不一致
curl -s "$GITLAB_HOST/api/v4/groups/mobilework" -H "PRIVATE-TOKEN: $GITLAB_ADMIN_TOKEN"
```
> 注册第一个用户后，回到 GitLab → 该 group → **Members**，应看到该用户被自动加为 **Maintainer**——这验证了 `GITLAB_ORG` 与入组流程都正确。

### 1.2 生成管理员 Personal Access Token(`GITLAB_ADMIN_TOKEN`)

python-auth 用这个令牌代表「管理员」去：创建 GitLab 用户、为用户签发访问令牌(登录 + worker)、把用户加进 group、(可选)建 group。这些都是**管理员专属操作**，所以令牌必须满足两个条件：

> **硬性要求**
> 1. **令牌的所有者必须是 GitLab 管理员(admin)账号** —— 不是普通用户。建议**专门建一个服务账号**(如 `mw-bot`)并设为 Administrator，而不是用某个真人的个人账号(便于交接/吊销、责任清晰)。
> 2. **scope 勾选 `api`**(完整读写)。GitLab 的 PAT 没有更细的「仅管理」scope，管理能力来自「所有者是 admin」+ `api`。

**Scope 选择**

| scope | 是否需要 | 说明 |
|---|---|---|
| `api` | **必须** | 创建用户、签发用户令牌、改 group 成员、建 group/项目都走它 |
| `sudo` | 否 | 本方案用管理员端点直接操作，不靠 sudo 代办；可不勾 |
| 其它(read_*, write_*) | 否 | `api` 已涵盖 |

**有效期建议**

- GitLab 16.x 起 PAT **必须设到期日**，实例默认最长 **365 天**(管理员可在 Admin 设置里调短)。
- 这个令牌**一旦过期，全员注册/登录的 GitLab 自动开通就会全部失败**。因此：
  - 设一个**有界但够长**的到期日(如 365 天)，并**设置日历提醒提前轮换**；
  - 轮换时在 GitLab 重新签发新令牌 → 更新 python-auth 的 `GITLAB_ADMIN_TOKEN` → 重启服务即可(用户数据不受影响)。
- 仅在自建实例、且确有需要时，才考虑**不过期令牌**(见下「方式 B」)；公网/合规环境**不建议**。

**方式 A — Web UI(推荐)**

1. 用**管理员账号**登录(或先在 Admin Area 把服务账号设为 Administrator)。
2. 右上头像 → **Edit profile / Preferences** → **Access Tokens** → **Add new token**。
3. 填：
   - **Token name**：`mobilework-auth`(可识别用途)。
   - **Expiration date**：填一个到期日(如一年后)。
   - **Scopes**：勾 **`api`**。
4. **Create personal access token** → **立刻复制**令牌(`glpat-…`，离开页面后不再显示)。
5. 写入 python-auth 的 `.env`：`GITLAB_ADMIN_TOKEN=glpat-…`。

**方式 B — gitlab-rails 控制台(自建实例，可建不过期令牌)**

在 GitLab 主机上：
```bash
sudo gitlab-rails runner '
  u = User.find_by_username("mw-bot") || User.admins.first
  t = u.personal_access_tokens.create!(
        name: "mobilework-auth",
        scopes: ["api"],
        expires_at: 365.days.from_now)   # 去掉本行可建「不过期」令牌(谨慎)
  puts t.token'
# 输出的 glpat-… 即 GITLAB_ADMIN_TOKEN
```

**创建后自检**(确认令牌可用且为管理员)
```bash
# 1) 令牌有效、且 is_admin=true
curl -s "$GITLAB_HOST/api/v4/user" -H "PRIVATE-TOKEN: $GITLAB_ADMIN_TOKEN" | grep -E '"username"|"is_admin"'
# 2) 能列用户(管理员端点)——返回数组而非 403 即 OK
curl -s "$GITLAB_HOST/api/v4/users?per_page=1" -H "PRIVATE-TOKEN: $GITLAB_ADMIN_TOKEN"
```
> `"is_admin": true` 是关键。若为 false，创建用户/签发他人令牌会 403——把令牌所有者在 Admin Area 设为 Administrator 后重试。

**安全要点**
- 该令牌等同**管理员权限**：只存在 python-auth 服务端的 `.env`(权限 600)，**绝不**进客户端、`VITE_*` 或仓库。
- 泄露立即在 GitLab **Revoke** 并重签。
- 与用户令牌区分：用户的登录令牌(`mobilework`)/worker 令牌(`mobilework-worker`)由本令牌**签发**，但各自独立、可单独吊销。

---


## 2. 部署 python-auth(认证 / 开通服务)

### 2.1 依赖与启动

```bash
cd python-auth
python -m venv .venv && source .venv/bin/activate   # 或用系统 python
pip install -r requirements.txt                     # fastapi + uvicorn[standard]

cp .env.example .env       # 按下表填写后 export，或用 --host/--port 覆盖
set -a; . ./.env; set +a   # 加载 .env 到环境
python main.py             # 默认 0.0.0.0:8000，单进程
```

> **必须单进程**：限流与短期缓存是进程内状态，多 worker 会各自计数导致限流失效。**不要**用 `uvicorn --workers N` / gunicorn 多进程。需要高可用就放到反代 + 单实例之后。

### 2.2 环境变量(python-auth)

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `MW_AUTH_HOST` | 否 | `0.0.0.0` | 监听地址 |
| `MW_AUTH_PORT` | 否 | `8000` | 监听端口 |
| `MW_AUTH_DB` | 否 | `./mobilework.db` | SQLite 账号库路径 |
| `GITLAB_HOST` | **是** | — | GitLab 地址(http://…) |
| `GITLAB_ADMIN_TOKEN` | **是** | — | 管理员 PAT(api) |
| `GITLAB_ORG` | **是** | — | 共享 group path |
| `GITLAB_EMAIL_DOMAIN` | 否 | `mobilework.local` | 合成用户邮箱域(也用于冲突判定) |
| `GITLAB_GROUP_ACCESS_LEVEL` | 否 | `40` | 入组权限(40=Maintainer) |
| `GITLAB_TOKEN_SCOPES` | 否 | `api,read_repository,write_repository` | 签发令牌 scope |
| `GITLAB_TOKEN_TTL_DAYS` | 否 | `30` | **登录**令牌有效期(天) |
| `GITLAB_WORKER_TOKEN_TTL_DAYS` | 否 | `365` | **worker**令牌有效期(天，全自动用) |
| `MW_CORS_ORIGINS` | 否 | 空(禁跨域) | 仅当有浏览器 web 端时填其 origin；桌面端无需 |
| `MW_REGISTER_CODE` | 否 | 空 | 设了则注册需带匹配 registerCode |
| `MW_SEED_DEMO` | 否 | 空(关) | `1` 注入演示弱口令账号；**生产留空** |

最小可用 `.env`：
```ini
GITLAB_HOST=http://192.168.1.10:8080
GITLAB_ADMIN_TOKEN=glpat-xxxxxxxxxxxxxxxx
GITLAB_ORG=mobilework
MW_REGISTER_CODE=your-invite-code      # 建议：挡住脚本化滥用
GITLAB_WORKER_TOKEN_TTL_DAYS=365
```

### 2.3 安全加固(公网暴露务必)

- **务必放在 VPN / 内网 / IP 白名单之后**(http 明文 + 令牌经线传输)。
- API docs 已默认关闭(无 `/docs`、`/openapi.json`)。
- `MW_SEED_DEMO` 留空(不注入 admin/demo/user1 弱口令)。
- `MW_REGISTER_CODE` 设一个邀请码(注意：分发到客户端的码不是真机密，只挡脚本滥用)。
- 已内置接口限流(注册/登录/刷新/worker 令牌)。
- 反向代理(可选)：用 nginx/caddy 终止连接、做 IP 白名单。即便加 TLS，对 GitLab 的 http 仍是内网假设。

### 2.4 systemd 示例(可选)

```ini
# /etc/systemd/system/mobilework-auth.service
[Unit]
Description=MobileWork Auth
After=network.target

[Service]
WorkingDirectory=/opt/mobilework/python-auth
EnvironmentFile=/opt/mobilework/python-auth/.env
ExecStart=/opt/mobilework/python-auth/.venv/bin/python main.py
Restart=on-failure
User=mobilework

[Install]
WantedBy=multi-user.target
```
```bash
sudo systemctl enable --now mobilework-auth
```

### 2.5 验证 python-auth

```bash
# 注册一个用户(带邀请码)，应返回 ok + gitlab.{host,org,username,token}
curl -s -X POST http://<auth-host>:8000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"Passw0rd!xx","displayName":"Alice","registerCode":"your-invite-code"}'
# 之后在 GitLab 后台应能看到用户 alice + group mobilework 的成员 alice(Maintainer)
```

---

## 3. 构建并分发 MobileWork 桌面应用

桌面应用要**每个用户安装一份**。先在一台构建机出安装包，再分发。

### 3.1 工具链

- pnpm(仅 pnpm)、Node 24(`.nvmrc`)、Bun 1.3.9+、Rust 工具链、`opencode` CLI。
- 构建机若存在 `wasteland/` 源码会用 Go 交叉编译 `wl`，否则用预编译的 `wasteland/bin/wl.exe`(已随仓库)。

```bash
pnpm install --frozen-lockfile
```

### 3.2 配置服务地址(渲染端，编译期注入)

编辑 `apps/app/.env.production`(或构建时用环境变量覆盖)：

| 变量 | 说明 |
|---|---|
| `VITE_AUTH_SERVER` | python-auth 地址，例 `http://<auth-host>:8000`(**必填**) |
| `VITE_GITLAB_URL` | 仅用于在 UI 展示仓库外链；留空则不展示。**绝不放 token** |
| `VITE_REGISTER_CODE` | 与 python-auth 的 `MW_REGISTER_CODE` 一致(注册时携带) |

```ini
# apps/app/.env.production
VITE_AUTH_SERVER=http://192.168.1.10:8000
VITE_GITLAB_URL=http://192.168.1.10:8080
VITE_REGISTER_CODE=your-invite-code
```

### 3.3 (可选)主进程回退凭据 / 模型 key

`apps/desktop/.env.demo.local`(由 `.env.demo.local.example` 复制，**gitignored**)。
- 启用了 python-auth 自动开通后，每个用户用**自己的** token，**`GITLAB_*` 可留空**(它只是「未启用自动开通」时的管理员兜底)。
- 若要给演示内置一个模型 provider，可填 `ZAI_CODING_PLAN_API_KEY=`(GLM Coding Plan)。否则用户在应用「模型」设置页自配。

```bash
cp apps/desktop/.env.demo.local.example apps/desktop/.env.demo.local
# 自动开通模式下 GITLAB_* 留空即可；按需填模型 key
```

### 3.4 出安装包

```bash
pnpm build                                  # 全量构建(scripts/build.mjs)
# 或仅打 electron 安装包：
pnpm --filter @openwork/desktop package:electron
```
产物为各平台安装器(electron-builder)。`wl`(.exe) 已随 `extraResources` 打包并经 after-pack 保留(win/mac/linux 均打)。

> 验证打包：解包安装器后确认 `resources/sidecars/wl(.exe)` 存在且可被 `resolveBinary('wl')` 命中。

---

## 4. 每台用户机器的前置依赖

`wl` 是对 `dolt` + `git` 的薄封装，二者**假定已安装**，应用启动会做 doctor 检测，缺失则在项目页顶部横幅引导。

| 依赖 | 安装 | 校验 |
|---|---|---|
| **dolt** | 见 https://docs.dolthub.com/ (各平台二进制) | `dolt version` |
| **git** | 系统包管理器 / git-scm.com (≥2.31，支持 GIT_CONFIG_COUNT) | `git --version` |
| **wl** | 随安装包，无需单独装 | 应用内 doctor / `wl --version` |

> 全自动「项目上下文」会用 git 浅克隆项目仓库到 `~/.mobilework/worktrees/`，因此 **git 必装**;dolt 是 wl 任务流转的硬依赖。

---

## 5. 跑通：注册 → 协作 → 全自动

每个用户在自己机器上：

1. **注册/登录**：打开应用 → 注册(用户名将同时是 GitLab 用户名)，填邀请码。python-auth 自动开通其 GitLab 账号 + 令牌，桌面端登录后用其自己的 token 操作。
2. **A 建项目**：项目页「新建」→ GitLab 自动建仓 + `wl create`。
3. **A 邀请 B、C**：项目详情「邀请」→ 输入用户名(自动补全已注册用户)→ 授 GitLab 写权限 + 生成待接受邀请。
4. **B、C 接受邀请**：项目页看到待接受项目 → 接受(= `wl join --direct`，拿到本地 dolt 克隆 + rig)。
5. **开启全自动**(A/B/C **各自**在本机)：项目详情右侧「自动化」区 → 打开「全自动」开关 → **首次输一次密码**开通长期 worker 令牌(之后免输)。
   - 开关旁出现「全自动运行中」绿色脉冲指示。
6. **A 输入总任务**：在「自动化」区的「总任务」框输入一句目标 → 「开始拆解」。
   - 拆解专家(智能体)自动拆成 2–6 个子任务，按成员轮流 `@B #组` / `@C #组` 发布到看板。
7. **B、C 自动执行**：各自的控制器轮询看板，认领 `@我` 的子任务 → 主进程用 worker 令牌克隆项目仓库 → 智能体在仓库内干活 → 产出经 git status 收集并上传到 `tasks/<id>/` → `wl done`(转待验收)。
8. **A 自动合并**：某组全部子任务待验收后，合并专家(智能体)汇总各产出 → 写 `tasks/<组>/RESULT.md` → 自动 `wl accept` 验收。
9. **查看成果**：看板任务卡「查看产出」/ 组筛选「查看合并成果」→ 应用内「资产」面板定位到对应文件夹预览。

> **模型要求**：智能体执行需要一个可用的 LLM。每个用户在「模型」设置页配置(或全局演示用 `ZAI_CODING_PLAN_API_KEY`)。无可用模型则智能体步骤会失败、任务停在原状态。

---

## 6. 验收清单(逐项对照 GitLab/dolt/wasteland)

| 步骤 | 在哪验证 | 应看到 |
|---|---|---|
| 注册 | GitLab 后台 | 同名用户 + group 成员(Maintainer)；存在名为 `mobilework` 的令牌 |
| 开通全自动 | GitLab 用户令牌页 | 多出名为 `mobilework-worker` 的长期令牌 |
| 建项目 | GitLab + 本地 | group 下新仓库；`~/.config/wasteland/wastelands/<org>/<db>.json` |
| 邀请 | GitLab 项目成员 | B/C 显示为成员 |
| 接受 | 本地 | `~/.local/share/wasteland/<org>/<db>/` 本地克隆 |
| 拆解 | 看板 | 2 个 `@B #g` / `@C #g` 子任务(待认领) |
| 执行 | 看板 + 仓库 | 任务转待验收；仓库 `tasks/<id>/` 出现产出文件 |
| 合并 | 仓库 + 看板 | `tasks/<组>/RESULT.md` + `_merged.md`；子任务转已完成 |
| 中途关机恢复 | — | 重开应用后，孤儿认领被自动重拾完成 |
| 令牌撤销 | — | GitLab 撤销 worker 令牌 → 下个 tick 自动暂停 + 横幅，重输密码恢复 |

---

## 7. 运维

### 7.1 删除账号(连同 GitLab 用户)

```bash
cd python-auth
python main.py --delete-user alice                 # 删本地账号 + GitLab 用户
python main.py --delete-user alice --keep-gitlab    # 只删本地，保留 GitLab
python main.py --delete-user alice --gitlab-hard-delete  # GitLab 硬删除(连贡献)
```
> 仅当 GitLab 用户邮箱属于 `GITLAB_EMAIL_DOMAIN`(我们开通的)才会删，避免误删真实用户。

### 7.2 令牌生命周期

- 登录令牌默认 **30 天**(`GITLAB_TOKEN_TTL_DAYS`)；过期后协作操作返回过期，应用弹密码刷新(`/api/auth/gitlab-refresh`，**必须重输密码**)。
- worker 令牌默认 **365 天**(`GITLAB_WORKER_TOKEN_TTL_DAYS`)；临期(<7 天)或过期 → 全自动自动暂停 + 横幅引导重新输密码开通。两类令牌相互独立、互不覆盖。

### 7.3 备份

- python-auth：备份 `MW_AUTH_DB`(SQLite，含账号 + 令牌密文)。
- GitLab：按其标准备份(仓库即所有项目数据 + dolt + 产出)。

### 7.4 安全要点(汇总)

- 全链路 http：**置于 VPN / 内网 / IP 白名单之后**。
- 不开 `MW_SEED_DEMO`；设 `MW_REGISTER_CODE`。
- python-auth 单进程；docs 关闭；限流开启。
- worker 令牌长期有效——它在 GitLab 中是独立可撤销令牌(`mobilework-worker`)，离职/换人时在 GitLab 撤销即可。
- 全自动需用户机器**保持应用打开且已登录**(调度器在前端进程，非后台守护)。

---

## 8. 故障排查

| 现象 | 排查 |
|---|---|
| 注册返回无 `gitlab` 字段 | python-auth 未配 `GITLAB_HOST`/`GITLAB_ADMIN_TOKEN`，或管理员 token 无 `api` 权限 |
| 建项目/加入失败「未找到 wl/dolt」 | 该机器未装 dolt/git，或 wl 未打进安装包(查 doctor 横幅) |
| 邀请报「用户名在 GitLab 不存在」 | 被邀请者尚未注册(必须先注册再被邀请) |
| 全自动不动 | 该用户未开全自动 / 未配可用模型 / worker 令牌缺失(看暂停横幅) |
| 子任务一直停在「进行中」 | 智能体未产出文件(模型不可用或任务需更多上下文)，达上限后会标失败、组卡住(状态行可见) |
| 看板不更新 | 已支持事件 + 30s 轮询；跨成员变更需各自 `wl browse` 同步，等下一拍或点刷新 |
| 全自动跑出 `external_directory` 提示 | (真机若遇到)给 opencode 配 `permission.external_directory` 放行 `~/.mobilework/worktrees/*` |

---

## 9. 容器化部署(docker-compose)

提供两种 compose 方案。容器化只覆盖**服务器侧**(GitLab + python-auth)；桌面应用仍需在每个用户机器安装(§3、§4)。

### 9.1 一键起:GitLab + python-auth(`deploy/`)

适合从零搭一套。因 GitLab 首启需数分钟、且管理员令牌/group 须在其就绪后创建，为**两阶段**带起：

```bash
cd deploy
cp .env.example .env          # 填 GITLAB_EXTERNAL_HOST / GITLAB_ROOT_PASSWORD / GITLAB_ORG / MW_REGISTER_CODE

# 1) 起 GitLab，等 healthy(约 3-5 分钟)
docker compose up -d gitlab
watch -n5 'docker compose ps'

# 2) 生成管理员 PAT(api) + 建 group，打印 GITLAB_ADMIN_TOKEN=...
docker compose exec \
  -e GITLAB_ORG="$(grep -E '^GITLAB_ORG=' .env | cut -d= -f2)" \
  -e SEED_ADMIN_TOKEN=glpat-mobilework-admin-0000000000 \
  gitlab gitlab-rails runner /dev/stdin < seed-gitlab.rb

# 3) 把打印出的 glpat-… 写进 .env 的 GITLAB_ADMIN_TOKEN，启动 auth
docker compose up -d --build auth
```

文件：`deploy/docker-compose.yml`(GitLab+auth)、`deploy/.env.example`、`deploy/seed-gitlab.rb`(建 PAT+group，幂等)、`deploy/README.md`(详细说明)。

> **`GITLAB_EXTERNAL_HOST` 必须是各用户机器可达的服务器地址**(LAN/公网，如 `192.168.1.10`)，**不能用 docker 服务名 `gitlab`**——该地址会原样下发给客户端做 git/dolt over http。auth 容器经宿主发布端口访问它；若容器路由不到宿主 LAN IP，给 `auth` 加 `extra_hosts: ["<GITLAB_EXTERNAL_HOST>:host-gateway"]`。

### 9.2 仅 python-auth(对接已有 GitLab)(`python-auth/`)

已有 GitLab 时只容器化认证服务：

```bash
cd python-auth
cp .env.example .env           # 填 GITLAB_HOST / GITLAB_ADMIN_TOKEN / GITLAB_ORG / MW_REGISTER_CODE …
docker compose up -d --build
```

文件：`python-auth/Dockerfile`(python:3.12-slim，非 root，单进程)、`python-auth/docker-compose.yml`、`python-auth/.dockerignore`。账号库持久化在卷 `auth-data:/data`(`MW_AUTH_DB=/data/mobilework.db`)。

> `.env` 的 `GITLAB_HOST` 必须是**容器内与各用户机器都能访问的同一地址**(服务器 LAN/公网)，**不要用 `127.0.0.1`**(那是容器自身)。它会原样返回给客户端。

### 9.3 容器化运维要点

- **持久化卷**：`auth-data`(账号/令牌库)；一键方案另有 `gitlab-config`/`gitlab-data`/`gitlab-logs`。定期备份。
- **删账号**：`docker compose exec auth python main.py --delete-user <用户名>`(同步删 GitLab 用户)。
- **令牌轮换**：管理员令牌到期 → 重签(或重跑 seed-gitlab.rb，先在 GitLab Revoke 旧的) → 更新 `.env` 的 `GITLAB_ADMIN_TOKEN` → `docker compose up -d auth`。
- **单进程**：镜像内 `python main.py` 即单进程 uvicorn(限流为进程内状态，勿改多进程)。
- **加固**：`MW_SEED_DEMO` 留空、设 `MW_REGISTER_CODE`、整体置于 VPN/内网/IP 白名单之后(http 明文)。

---

## 10. 卸载与数据清理(客户端)

默认卸载只移除程序本身，**保留**用户配置/数据(便于重装续用)。如需彻底清除残留：

**残留目录**(MobileWork/OpenWork + wasteland + OpenCode)：

| 目录(类 *nix 写法) | Windows | 内容 |
|---|---|---|
| `~/MobileWork` | `%USERPROFILE%\MobileWork` | **默认工作区**(会话/项目文件，含 `.opencode`) |
| `~/.mobilework` | `%USERPROFILE%\.mobilework` | 账号/会话/模型/按账号数据/任务仓库克隆 |
| `~/.opencode` | `%USERPROFILE%\.opencode` | OpenCode 二进制/本地配置 |
| `~/.config/mobilework` | 同左 | server.json / env.json(非 win) |
| (win 专属) | `%APPDATA%\mobilework` | env.json(Windows) |
| `~/.config/wasteland`、`~/.local/share/wasteland` | 同左(`%USERPROFILE%\…`) | wasteland 绑定 + 本地 dolt 克隆 |
| `~/.config/opencode`、`~/.local/share/opencode`、`~/.cache/opencode`、`~/.local/state/opencode` | 同左 | OpenCode 配置/数据/缓存/状态 |
| Electron userData/缓存 | `%APPDATA%\com.mobilework.app`、`%APPDATA%\MobileWork`、`%LOCALAPPDATA%\MobileWork` | 引擎令牌/工作区状态等(userData 显式按 appId 命名) |

> macOS 的 Electron userData 在 `~/Library/Application Support/com.mobilework.app`(及 `MobileWork`/`Caches`/`Logs`)；Linux 在 `~/.config/com.mobilework.app`。**注意 `~/MobileWork` 是默认工作区，含你的会话与项目文件**——「彻底清除」会一并删除；若把工作区移到了别处，需手动删除那个自定义位置。

### Windows — 卸载时勾选清除
NSIS 安装包**交互卸载**用卸载器内的 nsDialogs「卸载提醒」页替换系统 `MessageBox`（不启动桌面应用）：说明默认只移除安装程序；勾选「同时删除全部本地用户数据」才会清配置/工作区。
- **再想想** = 中止卸载（程序仍留在本机）。
- **确认卸载**且不勾选 = 只删程序，保留用户数据。
- **确认卸载**且勾选 = 删除程序并清除上述本环境残留。
- **`/S` 静默**（含自动更新）= 不进入该页，默认保留数据。
- 自定义逻辑见 `apps/desktop/build/installer.nsh`（`customUnWelcomePage` + `customUnInstall`）。覆盖升级跳过该页，删文件仍走 electron-builder 默认 `atomicRMDir`。

### macOS / Linux — 卸载后跑清理脚本
dmg(拖入废纸篓)与 AppImage 无卸载器钩子，卸载后用跨平台脚本清残留：

```bash
# 预演：仅列出将删除的目录（不删）
node apps/desktop/scripts/purge-data.mjs
# 实际删除
node apps/desktop/scripts/purge-data.mjs --yes
# 或：pnpm --filter @openwork/desktop purge:data -- --yes
```
脚本按平台计算上述目录(XDG 回退 `~/.config`/`~/.local/share`/`~/.cache`/`~/.local/state`)，默认 dry-run，需 `--yes` 才删除。Windows 上也可运行(等效于卸载时勾「是」)。

---

## 附录：端口与地址速查

| 服务 | 默认 | 谁访问 |
|---|---|---|
| python-auth | `:8000` | 所有用户桌面应用 |
| GitLab | 自定(例 `:8080`) | python-auth(REST) + 所有用户(git/dolt over http) |
| 桌面应用内嵌引擎 | 本机随机端口(127.0.0.1) | 仅本机 |

> 所有用户机器需能访问 **python-auth** 与 **GitLab** 两个地址。
