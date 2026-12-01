# Docker 远程服务 + 桌面连服务器

在**不改变现有本机功能与页面**的前提下，可用 Docker 部署共享的数据库、API 与 Web；同事用浏览器打开 Web，或用桌面端填写 API 地址后协作。成员智能体仍在用户本机执行端（或 SSH）运行。

本机开发/试用继续使用 [local-deployment.md](local-deployment.md) 与 `./scripts/deploy`，默认行为不变。

## 架构

| 组件 | 部署位置 | 说明 |
|------|----------|------|
| PostgreSQL（含 pgvector） | Docker `db` | 共享数据 |
| Go API | Docker `api` | 监听 `LISTEN_ADDR`（容器内默认 `0.0.0.0`） |
| Web Host（DSH） | Docker `web` | 浏览器入口，反代到 `api` |
| 桌面 Host + 执行守护进程 | 用户本机 | 可选：菜单「服务器地址…」指向远程 API |

## 启动 Docker

在仓库根目录：

```sh
cp deploy/docker/.env.example deploy/docker/.env
# 编辑 .env：至少设置 JWT_SECRET、POSTGRES_PASSWORD
# 把 MULTICA_PUBLIC_URL / FRONTEND_ORIGIN 改成同事能访问的主机地址

cd deploy/docker
docker compose --env-file .env up -d --build
```

默认端口：Web `19016`，API `8080`，Postgres `5432`。

- 浏览器：打开 `FRONTEND_ORIGIN`（例如 `http://服务器:19016`），注册账号即可。
- 桌面：菜单 **服务器地址…**，填入 `MULTICA_PUBLIC_URL`（例如 `http://服务器:8080`），保存后重连。留空则恢复本机一体服务。
- 内置 Work 需要模型时，在 `.env` 配置 `MULTICA_LLM_*`；可选挂载 `mobile-coder` 并设置 `WORKBENCH_WORK_MC_PATH`。

停止：

```sh
cd deploy/docker && docker compose --env-file .env down
```

数据在 named volumes：`workbench-db`、`workbench-uploads`、`workbench-sessions`。

## 桌面行为（默认不变）

- **未配置** `server.json`：与现在相同，本机启动 DB + API + Host。
- **已配置** API 地址：本机只起 Host（及执行端），`WORKBENCH_API` / `WORKBENCH_REMOTE_API` 指向远程；业务页面不变。

配置文件位置：运行目录下的 `server.json`（开发机一般在 `.local/standalone/server.json`）。

## 验收清单

本机回归（不配远程）：

- [ ] `./scripts/deploy desktop` 可登录、任务、盖楼、Work、本机执行端与改前一致

远程协作：

- [ ] `docker compose up` 后浏览器可注册/登录/建团队
- [ ] 两台桌面填写同一 API，可邀请与任务协作
- [ ] 桌面启用本机守护进程后，智能体任务回写服务器
- [ ] 桌面清空服务器地址后恢复本机一体模式

## 相关文件

- [`deploy/docker/docker-compose.yml`](../deploy/docker/docker-compose.yml)
- [`deploy/docker/.env.example`](../deploy/docker/.env.example)
- [`deploy/docker/README.md`](../deploy/docker/README.md)
