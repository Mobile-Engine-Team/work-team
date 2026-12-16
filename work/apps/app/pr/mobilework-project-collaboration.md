# MobileWork 项目协作（wasteland + GitLab）

> 状态：已落地端到端纵向切片（创建项目 → 建仓 + 邀请授权 → 加入 → 任务流转 → 资产浏览）。
> 引擎名「wasteland」不出现在用户可见 UI；对用户呈现为「项目 / 任务协作」。GitLab 为用户显式要求的外部服务，可出现。

## 背景

项目页面原为 mock（`ProjectItem` 仅标题，资产/任务/邀请为假数据或死按钮）。本特性把项目页面接到
**wasteland**（任务流转编排，二进制 `wl.exe`）与 **GitLab**（git 存储后端），实现多个 MobileWork 实例围绕
同一项目协作：

- 一个项目 = 一个 wasteland commons（dolt 数据库），以 GitLab 仓库为存储后端。
- 管理员创建项目：先用 GitLab API 建私有仓库，再 `wl create` 初始化 commons 并 push。
- 管理员邀请已注册用户：用 GitLab API 给同名 GitLab 用户授予 Developer（写）权限，对方再 `wl join --direct` 加入。
- 任务状态与 wasteland 生命周期对齐：`open → claimed → in_review → completed`（含 reject/unclaim）。
- 实际任务由 MobileWork 执行，wasteland 仅负责跨实例的状态流转管理。
- git 仓库即项目共享存储，在「资产」页浏览。

## 架构

复用单一 IPC 通道 `mobilework:invoke`，不新增 channel：

```
renderer(projects 域) → mobilework-client.ts invoke("wasteland:*"/"gitlab:*")
  → window.__MOBILEWORK__.invoke (preload)
  → ipcMain.handle("mobilework:invoke") → dispatch() (ipc.mjs)
  → wasteland.mjs(spawn wl.exe) / gitlab.mjs(GitLab REST)
```

| 关注点 | 位置 |
|---|---|
| GitLab REST（建仓/加成员/读仓库树/读文件） | `apps/desktop/electron/mobilework/gitlab.mjs`（主进程，token 不出主进程） |
| wl CLI 包装 + doctor + 项目绑定持久化 | `apps/desktop/electron/mobilework/wasteland.mjs` |
| IPC 路由 + `configure(runtime)` | `apps/desktop/electron/mobilework/ipc.mjs`（`registerMobileWorkIpc(ipcMain, { runtime })`） |
| runtime 暴露 `resolveBinary/resolveBinaryInfo/buildChildEnv` | `apps/desktop/electron/runtime.mjs` |
| 渲染端类型/客户端封装 | `domains/projects/project-collab-types.ts`、`domains/auth/mobilework-client.ts` |
| 创建/加入/邀请/任务/资产 UI | `domains/projects/{projects-page,project-detail,project-invite-modal,project-collab-tasks,project-collab-assets}.tsx` |

项目绑定（`CollabProject`）按账号持久化于 `~/.mobilework/data/<accountId>/wasteland/projects.json`（沿用 `store.writeScoped`）。

## 关键决策

1. **身份映射**：MobileWork 用户名 == GitLab 用户名。邀请用管理员 token `GET /users?username=` 查 user id，`POST /projects/:id/members`（access_level 30）。
2. **不依赖 glab**：协作走 wild-west + `wl join --direct`，从不调用 GitLab API（已核对 `wasteland/docs/gitlab-provider.md`「No glab needed」与 `federation.go:277` direct 跳过 fork）。glab 此前唯一的作用是给 dolt 配置 git 凭据；改由 `GITLAB_TOKEN` 在 wl 子进程运行时注入 git 凭据替代（见下）。运行依赖仅 `wl`+`dolt`。
3. **HTTP 仓库**：GitLab 仅 http。`GITLAB_HOST` 用 `http://`（裸主机名也按 http 处理）；REST、wl `--gitlab-host`、dolt git 远程 URL 全部走 http。
4. **共享写模型**：成员有仓库写权限 → `wl join --direct`（不 fork，直接 push main，wild-west）。

## git 凭据注入（替代 glab auth login）

dolt 对 GitLab 仓库使用 **git 二进制**（`git+http://…`，数据存于 `refs/dolt/data`），并要求非交互式 git 凭据。`wasteland.mjs` 在 spawn `wl` 前，按当前登录用户的 GitLab `host/token` 向子进程注入 git 配置（`GIT_CONFIG_COUNT/KEY/VALUE` 分层，不污染用户全局 gitconfig、保留 user.name/email）：

- `url.<http://oauth2:TOKEN@host/>.insteadOf = http://host/` —— git 把远程 URL 改写为内嵌凭据形式（主路径，GIT_TRACE 已验证 git 以 `http://oauth2:TOKEN@host/...` 调用 `git-remote-http`）。
- `credential.<host>.helper = <echo oauth2:TOKEN>` —— 备用，覆盖 `git credential fill` 路径。
- `credential.helper =`（置空）—— 清除继承的全局 helper（如 GCM 交互式弹窗）。
- `http.sslVerify = false`、`GIT_TERMINAL_PROMPT=0` —— 对 http 无害，避免交互挂起。

这样 dolt 推送/克隆在 http 下用 token 完成认证，无需安装或登录 glab。

## 任务产出文件存储（资产）

任务由 MobileWork 完成并产出文件，wasteland 只管流转。产出文件存进 git 仓库并在「资产」页浏览/上传：

- **存放模式**（`MW_ASSETS_REPO_MODE`，主进程读）：
  - `same`（默认）：存进**项目仓库的 main 分支**。dolt 只用 `refs/dolt/data`/`__dolt_remote_info__`，从不碰 `refs/heads/main`（已查 dolt 源码 `git_refs.go`/`git_blobstore.go` + 实测验证），故文件与 dolt 数据同仓库**互不影响**；dolt 的 fetch/push 按 ref 精确限定（`--refmap=` + 单 refspec、空仓库起步不全量 clone），文件不会拖慢 dolt。
  - `separate`：每项目另建 `<db>-assets` 仓库（`initialize_with_readme`，main 干净存在）。
  - 绑定里记 `assets:{mode,projectId,branch}`，资产页据此读写。
- **写入**：`gitlab.commitFile`（`POST /repository/commits`，base64，create→update 回退）用**用户自己的 token**提交——归属正确、按其仓库权限受控。资产页「上传文件」/「新建文件夹」走此路径。
- **权限**：成员凭 `GITLAB_ORG` group 成员身份可读写；`separate` 模式邀请时 `addMember` 同时授权项目仓库与 `<db>-assets`（`assetsProjectId`）。403 时提示「无写入权限」。
- **same 模式首提交**：`wl create` 只写 dolt ref、不建 `main`，故 admin 建项目后用 `ensureBranch` 在 main 种一个 README 确立分支（空仓库首提交行为待真实 GitLab E2E 验证）。

## 每用户 GitLab 凭据（无需手填）

用户注册/登录时由 **python-auth**（用管理员 token）自动开通同名 GitLab 账号、签发令牌、并把该用户加入 `GITLAB_ORG` group（Maintainer，使其令牌可建仓+推送），见 `python-auth/main.py`。桌面端登录流程消费这些凭据：

- `mobilework-client.ts` 的 login/register 把 `authServer`(VITE_AUTH_SERVER) 传给主进程；
- `store.mjs ensureGitlabForAccount` 调 python-auth 取回 `{host,org,username,token}`，存入 `~/.mobilework/data/<accountId>/gitlab.json`（幂等：已存在则复用）；
- `ipc.mjs` 在 auth:login/register/current 时 `setActiveGitlabCreds`，`gitlab.mjs`(REST) 与 `wasteland.mjs`(git/wl) 优先用**当前用户自己的 token**，仅在缺失时回退到 `.env.demo.local` 的管理员 token。

效果：用户无需在客户端手填 GitLab 地址/令牌；每个用户以自己的 GitLab 身份建仓/推送/邀请，权限由其 group/项目成员身份约束。`.env.demo.local` 的 `GITLAB_*` 退化为「未开通自动配置时」的回退。

## 打包

- `apps/desktop/scripts/prepare-sidecar.mjs`：Windows 构建时把 `wasteland/bin/wl.exe`（或 `WASTELAND_WL_BIN`）复制进 `resources/sidecars/wl.exe`（缺失只 warn）。
- `apps/desktop/electron-builder.yml`：`win.extraResources` filter 增加 `wl.exe`。
- `apps/desktop/scripts/electron-after-pack.cjs`：prune 前 `keep.add("wl.exe")`（否则会被裁掉）。

## .env 配置

| 变量 | 文件 | 侧 | 用途 |
|---|---|---|---|
| `GITLAB_HOST` | `apps/desktop/.env.demo.local` | 主进程 | wl/dolt/REST 实例地址（http://） |
| `GITLAB_TOKEN` | 同上 | 主进程 | 建仓/加成员/读仓库（api 权限 PAT） |
| `GITLAB_ORG` | 同上 | 主进程 | 项目仓库所属 group |
| `VITE_GITLAB_URL` | `apps/app/.env.production` | 渲染端 | 仅展示仓库外链（**不放 token**） |

## 端到端流程

- **建项目**：`gitlab.ensureRepo`（建/取私有仓库）→ `wl create org/db --gitlab --gitlab-host H --handle user --name 名` → 持久化 `role:admin`。
- **邀请**：`GET /users?username` → `POST /projects/:id/members {user_id, access_level:30}` → 记录到 admin 绑定的 members[]。
- **加入**：`wl join org/db --gitlab --gitlab-host H --fork-org org --handle user --direct` → 持久化 `role:member`。
- **任务流转**：`wl --wasteland org/db <post|claim|done|accept|reject|unclaim> …`，读用 `wl --wasteland org/db browse --json`（browse 前 `wl sync`）。
- **资产**：`GET /projects/:id/repository/tree`（隐藏 `.dolt/`）+ `…/files/:path/raw` 预览。

## 验证

**前置**：装好 `dolt` 与 `git`（dolt 用 git 二进制传输 git+http 远程）；**无需 glab**；GitLab（http）可达且存在匹配 `GITLAB_ORG` 的 group；两个 MobileWork 账号，其用户名 == 两个 GitLab 用户名；填好 `apps/desktop/.env.demo.local` 的 `GITLAB_HOST`(http://)/`GITLAB_TOKEN`/`GITLAB_ORG`。

**已执行的静态检查**：
- `pnpm typecheck` —— 通过（无 any/as 报错）。
- `pnpm build:ui` —— 通过（17s 构建成功）。
- `node --check` 全部新增/修改的 `.mjs`/`.cjs` —— 通过。
- `wl.exe version` / `wl browse --help` / `wl --help` —— 确认二进制可运行、`--json`、`--wasteland` 持久化 flag、各子命令 flag 与包装器一致。

**手动 E2E（两实例，待真实 GitLab 环境执行）**：
1. admin 新建项目 → 验证 GitLab 仓库创建 + `~/.config/wasteland/wastelands/<org>/<db>.json` + 本地 dolt clone。
2. 邀请 member → GitLab 项目成员显示 Developer(30)。
3. member「加入项目」输入项目名 → 加入成功、绑定持久化。
4. member 发布任务 → admin 刷新（sync）后在「任务」看板可见。
5. member 认领 → 提交完成；admin 验收通过 / 退回。
6. 仓库根提交一个文件 → 「资产」tab 列出、点击预览、文件夹导航。
7. 把 `dolt` 移出 PATH → 项目页 doctor 横幅出现、建/加入按钮禁用。
8. `pnpm build`（Windows）→ 解包安装器 → `resources/sidecars/wl.exe` 存在且 `resolveBinary('wl')` 命中。

## 已知边界 / 暂留 mock

- 动态(activity)面板、专家/技能/连接器侧栏、AI composer、存储配额标签仍为 mock；资产的 updatedBy/size/updatedAt 暂以「-」呈现（需 per-file commit 查询，暂缓）。
- 协作项目暂不支持重命名（名称与仓库绑定）。
- 中文项目名按确定性 slug（`proj-<sha1>`）映射仓库路径；admin 与 member 须输入完全一致的项目名才解析到同一仓库。
- `wl` 通过 dolt 远程把 commons push 到 GitLab，需对目标实例实测确认 dolt↔GitLab 传输可用。
