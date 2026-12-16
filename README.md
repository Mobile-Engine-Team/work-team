# Work Team · MobileWork V3

首次准备会安装锁定的依赖、验证并下载 Multica 上游源码，再从当前仓库编译前端和服务端。个人办公和资源页使用随仓库分发的 [MobileWork 源码](work/README.work-team.md)。

## 在线部署（Docker API / 数据库，本机桌面和执行器）

见 [在线部署说明](deploy/docker/README.md)。Compose 仅运行 API 和 PostgreSQL；桌面、守护进程、Mobile Coder 及文件/命令执行始终位于执行电脑。默认 Work 通过服务端队列调度已绑定的本机 MC，不在服务器上运行。

Windows 源码版统一验收入口为 `node tests/online-acceptance.mjs`，使用隔离测试账号、本机原生桌面和已登录的真实 MC 模型。当前实际通过范围与未通过项见 [Windows 验收记录](deploy/docker/WINDOWS-ACCEPTANCE.md)，不可用历史基线代替本分支的完整验收。

## 在 macOS 上运行

需要 Git、Python 3.9+ 和 Homebrew。桌面默认连接本机 `127.0.0.1:8080`，首次运行请按[在线部署说明](deploy/docker/README.md#服务端)在同一台机器启动 Docker API。

```sh
brew install node@24 bun go postgresql@18 pgvector
./scripts/deploy setup
./scripts/run-desktop          # 或 ./scripts/deploy run — 编译最新前端/后端并打开桌面端
```

`desktop` 生成并打开原生 `.app`，启动本机 Host 并连接 Docker API。浏览器可用 `./scripts/deploy open` 连接同一 API，也可用 `WORKBENCH_REMOTE_API=local ./scripts/deploy open` 启动本机 PostgreSQL 和 API。首次进入时注册新账号即可体验协作。团队执行器及模型按[本机部署说明](docs/local-deployment.md)配置。

## 目录

| 目录 | 内容 |
|---|---|
| [`backend/`](backend/README.md) | Go 服务增量、数据库迁移和校验后的 Multica 上游组装 |
| [`desktop/`](desktop/README.md) | Electron 主进程、原生交互和浏览器共用的渲染基础组件 |
| [`packages/`](packages/) | 工作区、任务、成员等 DSH 插件，以及 Host 和执行桥 |
| [`work/`](work/README.work-team.md) | 个人办公和资源页使用的 MobileWork 源码、运行时与锁文件 |
| [`docs/`](docs/) | [部署](docs/local-deployment.md)、[设计稿及原型](docs/design/README.md)、[V3 验收](docs/v3/验收矩阵.md)和历史基线 |
| `scripts/`、`tests/` | 构建、开发启动与验收 |

## 开发与更新

```sh
./scripts/deploy stop                 # 若本仓库的服务已在运行
./scripts/deploy setup                # 从当前源码编译，不使用预构建前端
./scripts/deploy pnpm check:types
./scripts/deploy pnpm test
./scripts/run-desktop
```

日常想立刻看到最新桌面端：`./scripts/run-desktop`（或 `./scripts/deploy run` / `pnpm desktop`）会编译 `packages/ui-*`、按需重编本机 api，重启 Host 并以 `--workbench-reload` 打开 `.app`。`./scripts/deploy desktop` 只打开已有包，不重编。开发时可开着窗口跑 `./scripts/deploy watch`，改 UI 后自动构建并重载。`./scripts/deploy package` 只生成本机 `.app`，不打开它。本机账号、数据库、模型凭据、日志和下载缓存均不入 Git。更多见[运行与复验](docs/v3/运行与复验.md)和[桌面运行说明](docs/desktop-runtime.md)。
