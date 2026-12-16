# macOS 本机部署

从组织私有仓库克隆后，在仓库目录执行。需要 Git、Python 3.9+ 和 Homebrew。首次准备通过 GitHub、npm 和 Go 模块代理下载公开依赖。桌面默认连接 `127.0.0.1:8080`，请先按 [Docker API 部署说明](../deploy/docker/README.md#服务端)启动本机服务。

```sh
brew install node@24 bun go postgresql@18 pgvector
./scripts/deploy setup
./scripts/deploy desktop
```

`setup` 校验 PostgreSQL 的 pgvector，安装锁定的 DSH、工作台及内嵌 MobileWork 依赖，并从本仓库构建渲染插件、个人办公服务、Multica API、迁移工具和执行端。详见 [部署依赖来源](../deploy/README.md)。

`model` 在终端隐式读取自己的 DeepSeek API Key，写入 `.local/standalone/model.private.json`。内置 Work 对话、A2UI 查询与视图刷新，以及新启用的本机 Pi 执行端使用这份配置。真实调用由试用者在界面主动发起。更换 Key 后先运行 `./scripts/deploy stop`，再打开客户端并重新启用执行端。省略此步时可以体验登录、工作区、任务及收件箱等协作功能。 [DeepSeek 配置说明](https://api-docs.deepseek.com/zh-cn/api_samples/chat_curl/)

`desktop` 构建并打开使用当前 checkout 的原生 `.app`。`open` 启动 DSH Host，然后用默认浏览器打开登录页。使用 `WORKBENCH_REMOTE_API=local ./scripts/deploy open` 可在浏览器模式下同时启动本机 PostgreSQL 和 Multica API。注册新账号后，在「协作空间 → 运行时」启用本机执行端，再选择 Pi 新建智能体。可用智能体上的「测试模型调用」核对配置，随后把任务分派给它。若安装了 Codex，可在 Codex 智能体的模型设置里登录，授权保存于该执行端资料。

## 内置 Work 与 Mobile Coder 执行器

MobileWork 与 Multica 的 Mobile Coder (`mc`) 运行时共用执行协议。内置 Work 是默认助手，不需要新建智能体或绑定到某个成员的机器；其普通回复渲染 Markdown，协作空间检索和看板生成由已有的权限检查和 A2UI 查询链执行。

源码部署或未打入执行器的安装包，需要登记 MobileWork 同源的 Mobile Coder 构建产物，或使用已安装且可信任的 `mobile-coder`：

```sh
./scripts/deploy stop
./scripts/deploy executor /绝对路径/mobile-coder
./scripts/deploy model
./scripts/deploy desktop
```

`executor` 只保存在本机运行目录的绝对路径，不复制配置或凭据。终端启动也可通过 `MULTICA_MC_PATH` 指定执行器；它优先于已登记路径，其次才检查运行目录中的 `bin/mobile-coder`、`bin/mc` 和 `PATH` 中的 `mobile-coder`。不自动把路径中的 `mc`（也可能是 Midnight Commander）当成 Mobile Coder。

构建独立 macOS 安装包时，可通过 `WORKBENCH_PACKAGE_MC_BINARY=/绝对路径/mobile-coder ./scripts/deploy package` 将受信任且有权分发的原生可执行文件打入包内。需与包架构匹配，且不能依赖包外的非系统动态库；不支持指向 Node 启动脚本。此构建输入不会打入账号、模型配置或 API Key。带执行器的安装包首次运行不必登记 CLI，仍需配置模型。

成员仍可在「协作空间 → 运行时」启用本机执行端，把独立智能体绑定到 Mobile Coder、Codex、Pi 等原生运行时。成员执行端的 `MOBILE_CODER_CONFIG` 和 `MULTICA_MC_MODEL` 是可选设置，**不用于内置 Work**。内置 Work 使用独立临时配置并禁止模型访问本机工具，这不是操作系统沙箱，只能登记受信任的 CLI。

## 管理本地服务

```sh
./scripts/deploy open b
./scripts/deploy status
./scripts/deploy stop
```

- `open b` 打开第二个客户端，与默认的 A 共用本机协作服务。可用两个新账号演练邀请与任务交接。
- `start api` 单独启动 PostgreSQL 和 Multica API。稍后运行 `open` 可接入已有本机服务。
- `status` 查看本产品记录的四个进程。A/B Host 用回环端口 19016/19017，API 用 19015，数据库用 54359。收到端口占用提示时，先退出占用这些端口的旧试用实例。日志在 `.local/standalone/logs/`。
- `stop` 停止此部署登记的执行端、Host、API 和数据库。账号、文件、对话和任务保留在 `.local/standalone/`。更新代码后先停服务，再运行 `setup` 和 `open`。

浏览器版使用同一套协作服务和插件。原生菜单、系统文件选择器导入 Codex 登录和 SSH 信任对话框需要桌面客户端。每位同事的本机试用数据独立，A/B 协作是在同一台 Mac 的本地服务上体验。

## 重放验收

在安装了 Python Playwright 和 Google Chrome 的 Mac 上执行：

```sh
python3 tests/migration/source_deployment.py --output .local/source-deployment-evidence.json
```

测试重新准备独立运行目录，在隔离端口运行两个浏览器账号。工作台和实际 Pi CLI 都连接临时回环模型服务器。复验后停止这轮服务。[macOS Apple Silicon 回放结果](migration-evidence/regression/source-deployment.json)
