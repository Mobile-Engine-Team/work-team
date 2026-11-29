# 后端

- `workbench/server/`：工作团队功能的 Go 源码、迁移和服务测试。
- `workbench/backend.patch`：工作团队功能修改 Multica 已有文件的增量。
- `workbench/mobilework.patch`：默认 Work 的原生 `mc` 接入、会话看板版本和相关 API 调整。
- `upstream/demo-v2.patch`：固定 Multica 上游与选用基线之间的服务端差异。
- `assemble.sh`：校验固定的 Multica 归档，依次应用增量并覆盖本仓维护的 Go 源码。构建和 Go 测试共用这个入口。

从仓库根运行 `./scripts/deploy setup` 构建 API、迁移程序和执行端。首次从 GitHub 下载归档，随后复用 `.local/downloads/` 中 SHA-256 校验过的归档；不会读相邻源码目录，也不需要维护第二份 Git checkout。构建只在 `.local/` 下生成文件。Go 测试入口是 `tests/v3/go-tests.sh`。
