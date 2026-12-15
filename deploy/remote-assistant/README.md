# 远程 24 小时助手

在客户端团队协作空间的「运行机器与运行时」添加节点，为每个进程单独生成接入配置。节点通过出站 HTTPS 注册和轮询，每个节点只领取绑定到自身的智能体任务。创建和轮换时获取的接入码作为节点凭证使用。

## 构建独立程序

在仓库根目录执行：

```sh
build_dir="$(mktemp -d)"
./backend/assemble.sh "$build_dir" "$PWD/.local/downloads"
cd "$build_dir/server"
GOTOOLCHAIN=go1.26.9 GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o remote-assistant ./cmd/remote-assistant
GOTOOLCHAIN=go1.26.9 GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -o remote-assistant.exe ./cmd/remote-assistant
```

把对应程序复制到目标服务器。设置客户端生成的环境变量，再启动二进制。Windows 可在设置好环境变量的 PowerShell 中运行 `./remote-assistant.exe`，并使用任务计划程序在开机时以专用账号运行它。

Linux 上使用 systemd 时，将程序安装到 `/usr/local/bin/remote-assistant`，将模板安装到 `/etc/systemd/system/workteam-remote@.service`，并创建供该服务使用的 `workteam-remote` 系统账号。实例名使用生成配置中的 `NODE_ID`。为每个实例保存独立的 `/etc/workteam-remote/<实例>.env`，创建该实例配置中指定的 `WORK_DIR`，并将目录归属设为服务账号。环境文件由 root 保管，模型 JSON 需允许服务账号读取。运行 `systemctl daemon-reload`，再运行 `systemctl enable --now workteam-remote@<实例>`。

`MODEL_CONFIG` 指向该实例的 JSON 文件，填入模型服务完整的 Chat Completions URL 和模型名。模型密钥在运行服务器上通过 `MODEL_API_KEY` 设置。

```json
{
  "url": "https://model.example.com/v1/chat/completions",
  "model": "team-assistant"
}
```

## Docker Compose

将每个节点的客户端配置保存成独立的环境文件。容器模式下 `MODEL_CONFIG` 使用宿主机模型 JSON 的绝对路径，并确保容器用户能读取该文件。为每个节点使用不同的 Compose 项目名：

```sh
docker compose --env-file node-a.env -p workteam-node-a -f deploy/remote-assistant/compose.yaml up -d --build
docker compose --env-file node-b.env -p workteam-node-b -f deploy/remote-assistant/compose.yaml up -d --build
```

使用同一节点凭证的第二个进程需要等待现有实例的心跳租约过期。不同节点可以同时运行。服务端配置和本机 `MAX_CONCURRENCY` 中较小的值控制每个实例的并发。轮换接入码后，更新部署文件并重启对应实例。环境文件应限制为部署账号可读。

当前发行包通过 `chat-completions` harness 处理智能体文本对话和任务。授权材料随任务传入模型服务，节点接入凭证、连接器密钥和成员登录凭证均不进入模型请求。
