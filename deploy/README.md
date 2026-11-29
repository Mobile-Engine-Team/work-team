# 部署工具依赖

`package.json` 和 `package-lock.json` 锁定部署需要的 DSH CLI 和 pnpm。`scripts/deploy setup` 将其安装到本机 `.local/standalone/tools/`，再从当前仓库源码构建浏览器插件及 [Multica 服务](../backend/README.md)。不再使用预构建的 `renderer.tar.gz`。

数据库、账号、API Key 与日志均保存在 Git 忽略的本机运行目录。使用方法见[本机部署](../docs/local-deployment.md)。
