# 在线部署

## 服务端

在仓库根目录执行，使用新的 Compose 项目与空卷，无需迁移原数据。复制 `deploy/docker/.env.example` 到**新的私有文件**，不要覆盖已有 `.env`。为 `POSTGRES_PASSWORD` 和 `JWT_SECRET` 各生成一个独立的随机值（例如 `openssl rand -hex 32`）；`MULTICA_VCS_SECRET_KEY` 必须是 32 字节随机数的标准 Base64（`openssl rand -base64 32`），创建后应与数据库一起备份，不要随重启轮换。

```sh
docker compose --env-file /path/to/private.env -p workteam-online -f deploy/docker/compose.yaml up -d --build --wait
docker compose --env-file /path/to/private.env -p workteam-online -f deploy/docker/compose.yaml ps
```

只有 `db`、`api` 两个服务。API 默认发布到服务器的 `127.0.0.1:8080`，数据库不发布端口。跨机器连接时，在主机反向代理配置 HTTPS（包括 WebSocket Upgrade、长连接和附件上传），并将 `MULTICA_PUBLIC_URL` 设为客户端实际访问的 HTTPS 根地址。远程电脑上的 `127.0.0.1` 不是服务器。备份 PostgreSQL 和 uploads 卷；重启勿使用 `down -v`。

团队内置 Work 固定部署在服务端。执行器必须与 **API/Docker 的 CPU 架构一致**（例如本机 Apple Silicon 容器多为 `arm64`，云主机常见 `amd64`）。仅把文件放到目录且 `+x` 不够：服务端会解析 ELF/Mach-O 架构；不匹配时激活页「安装执行器」直接标红并给出原因，避免假绿后验证 503。

在仓库根目录用脚本登记（自动检测 Docker/主机架构，也可 `--arch` 指定）：

```sh
./scripts/prepare-hosted-runner /绝对路径/linux-匹配架构-mobile-coder
# 例：Apple Silicon 本机 Docker
./scripts/prepare-hosted-runner --arch arm64 /绝对路径/mobile-coder-linux-arm64
```

脚本会写入 `$WORKTEAM_HOSTED_RUNNER_DIR/mobile-coder` 与 `mobile-coder-linux-<arch>`。目录内可同时放多架构副本，API 会按当前进程架构自动选用匹配文件。私有环境文件还需设置 `WORKTEAM_HOSTED_RUNNER_DIR`、`MULTICA_LLM_BASE_URL`、`MULTICA_LLM_DEFAULT_MODEL` 和 `MULTICA_LLM_API_KEY`。挂载范围仅为执行器目录，并设为只读。

```sh
docker compose --env-file /path/to/private.env -p workteam-online -f deploy/docker/compose.yaml -f deploy/docker/team-work.compose.yaml up -d --build --wait
```

## 桌面电脑

1. 在本机运行本分支的桌面端；原 macOS 入口仍是 `scripts/deploy desktop`。从菜单「服务器地址」设置 HTTPS 根地址（单机验收允许显式端口的 `http://127.0.0.1`），在原登录界面登录。macOS 留空仍可使用原有本地模式。
2. 在执行电脑安装并配置 Mobile Coder。本机执行端登录后按设备偏好自动连接，也可在运行时页面手动启用。个人工作区的 Work 可绑定本人在线的 Mobile Coder。重新打开设置，点击「测试模型调用」验证已保存的模型。
3. 团队看板由服务端模型对当前可见数据发起只读查询，并校验 A2UI 数据绑定和格式。Windows 源码启动方式如下（需要 Node.js 24、pnpm、Bun 1.3.14+、Git Bash、Python、Go 1.26.9、Windows Electron 35.7.5 和原生 Mobile Coder）。在 Git Bash 运行：

```sh
pnpm install --frozen-lockfile && pnpm setup:work && pnpm build
export PYTHONUTF8=1
# 若 Windows 的 Python 命令名是 python，先执行以下两句
python3() { python "$@"; }; export -f python3
bash backend/assemble.sh "$PWD/.local/online-desktop/src" "$PWD/.local/online-desktop/cache"
(cd .local/online-desktop/src/server && go build -o ../../workteam.exe ./cmd/multica)
(cd .local/online-desktop/src/server/workbench-pi && pnpm install --frozen-lockfile)
npm install --prefix .local/online-desktop/tools @deepseek-ai/dsh@0.2.1-rc.3
```

然后在 PowerShell 启动：

```powershell
# 仅显式启用 Pi 时才需要执行电脑的 MULTICA_LLM_BASE_URL / MULTICA_LLM_API_KEY / MULTICA_LLM_DEFAULT_MODEL。
.\scripts\windows-desktop.ps1 -Electron C:\Tools\Electron\electron.exe -Workteam .local\online-desktop\workteam.exe -Tools .local\online-desktop\tools -MobileCoder C:\Tools\MobileCoder\mobile-bin.exe -PiScript .local\online-desktop\src\server\workbench-pi\main.mjs
```

## 可重复验收

只在隔离的空库运行。本机测试会创建测试账号与工作区记录，退出时停止测试执行器。所有模型响应来自执行电脑上的 HTTP fixture，真实 daemon、Mobile Coder、Pi 和 Electron 不替换为 fixture，也不容器化。`MULTICA_WORKBENCH_PI_SCRIPT` 指向本机已安装依赖的 Pi 脚本以包含动态看板测试；提供最后两个参数则通过真实桌面登录、自动启用 daemon、发消息并刷新。运行时共享及绑定由测试 API 设置。

```sh
node tests/online-native.mjs http://127.0.0.1:8080 /path/to/workteam /path/to/mobile-coder /path/to/electron /path/to/dsh-tools
```

### Windows 源码版 Mobile Coder 验收

在本机使用 Mobile Coder 仓库规定版本的 Bun。在独立的 Mobile Coder 检出目录按该仓库指南准备依赖，再运行 `bun run --cwd apps/cli build --single`（构建脚本会重新生成该检出目录中的 `apps/cli/dist`）。Windows x64 可执行文件位于 `apps/cli/dist/mobile-coder-dist/mobile-coder-windows-x64/bin/`。同一程序支持交互 TUI、`login` 和 `run --format json`；把它的绝对路径传给启动器 `-MobileCoder`。登录只在执行端进行，不把个人配置、token 或模型环境变量复制到 Compose。

`tests/online-native.mjs` 使用一次性工作区和本机可控的模型响应，测试原生进程、队列、真实 CLI 写入及 API 独立读回。运行 A2UI 用例须提供 `MULTICA_WORKBENCH_PI_SCRIPT`，运行桌面用例须传 Electron 和 DSH 路径。它不能替代已登录生产模型的自由对话、真实团队多人交互或另一操作系统的验收。服务探活只说明 HTTP 进程可访问，不代表数据库写入可用。

### 真实模型与团队验收

Windows 可运行 `node tests/online-acceptance.mjs` 顺序执行单元测试、类型检查、构建、四账号 API、原生智能体/执行端/小队、三身份完整桌面及真实 Work/A2UI。设置 `MW_V3_API`、`MW_TEST_WINDOWS_INSTALL`、`MW_TEST_ELECTRON`、`MULTICA_MC_PATH`、`MW_V3_LIVE_MODEL`，可通过 `MW_ACCEPTANCE_EVIDENCE` 指定本机证据目录。所有阶段完成且源码指纹未变化时报告才可能通过。不要在桌面测试运行中重新构建或修改被测源码。

在独立的验收部署运行 `node tests/v3/service.mjs --online-team`（环境变量 `MW_V3_API` 指向本机 API），检查邀请、蓝图发布、任务交接、私聊附件及访问隔离，无需 SQL fixture。将 `WORKBENCH_TEST_LIVE_MODEL` 设置为本机 MC 的完整 `provider/model` 后运行 `tests/online-native.mjs`，可实测 MC 生成看板和保存刷新、真实 CLI 写入，以及独立 API 回读。此模式会向用户已选的模型发送合成测试数据。清除该变量即可运行固定响应回归。

在 Windows 启动命令后追加 `-InitialServerUrl http://127.0.0.1:8080 -InstallShortcut` 可安装桌面快捷方式（不会覆盖已有服务器设置）；快捷方式引用本机源码和二进制，不能删除其所在目录。已安装 `mobile-coder.exe` 时可省略 `-MobileCoder`。容器健康检查使用 `/readyz` 同时确认数据库和迁移可用。
