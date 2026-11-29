# 桌面端

- `main.mjs`、`menu.mjs`：Electron 主进程、原生菜单和系统对话框。
- [`renderer/`](renderer/README.md)：随仓管理的基础组件、SDK、样式和产品资源。实际页面插件由 `packages/ui-*` 提供，浏览器和桌面共享。

在仓库根执行 `./scripts/deploy setup` 后，以 `./scripts/deploy desktop` 启动或 `./scripts/deploy package` 只构建。打包器校验 Electron 归档，对 `.app` 做本机签名，并把当前 checkout 和运行资料位置写入本机启动器。移动仓库后重新执行打包；不需要冻结客户端 checkout。
