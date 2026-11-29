# Work Team · MobileWork V3

只需要这个仓库。首次准备会安装锁定的 npm 依赖、验证并下载 Multica 上游源码，再从当前工作区编译前端和服务端；不需要 V2、Multica 或 DSH 的源码仓库。

## 在 macOS 上运行

需要 Git、Python 3.9+ 和 Homebrew：

```sh
brew install node@24 go postgresql@18 pgvector
./scripts/deploy setup
./scripts/deploy desktop
```

`desktop` 生成并打开原生 `.app`，同时启动本机数据库、API 和 Host。也可以运行 `./scripts/deploy open` 在浏览器打开同一产品。首次进入时注册新账号即可体验协作。内置 Work 使用 Multica 的原生 `mc` 执行器。要启用它，先用 `./scripts/deploy executor /绝对路径/mobile-coder` 登记受信任的 Mobile Coder CLI，再用 `./scripts/deploy model` 配置模型。Codex、Pi 等可继续按[本机部署说明](docs/local-deployment.md)启用。

## 目录

| 目录 | 内容 |
|---|---|
| [`backend/`](backend/README.md) | Go 服务增量、数据库迁移和校验后的 Multica 上游组装 |
| [`desktop/`](desktop/README.md) | Electron 主进程、原生交互和浏览器共用的渲染基础组件 |
| [`packages/`](packages/) | 工作区、任务、成员等 DSH 插件，以及 Host 和执行桥 |
| [`docs/`](docs/) | [部署](docs/local-deployment.md)、[设计稿及原型](docs/design/README.md)、[V3 验收](docs/v3/验收矩阵.md)和历史基线 |
| `scripts/`、`tests/` | 构建、开发启动与验收 |

## 开发与更新

```sh
./scripts/deploy stop                 # 若本仓库的服务已在运行
./scripts/deploy setup                # 从当前源码编译，不使用预构建前端
./scripts/deploy pnpm check:types
./scripts/deploy pnpm test
./scripts/deploy desktop
```

只改前端时可用 `./scripts/deploy pnpm build` 生成插件，再重启对应本机 Host。`./scripts/deploy package` 只生成本机 `.app`，不打开它；该 `.app` 使用当前 checkout 和本机依赖，不是可单独拷走的安装包。本机账号、数据库、模型凭据、日志和下载缓存均不入 Git。更多见[运行与复验](docs/v3/运行与复验.md)和[桌面运行说明](docs/desktop-runtime.md)。
