# Work Team 内嵌的 MobileWork

此目录收录 MobileWork 提交 `b37f0e8924872a8cc8f1fc103bd531f1c8d6fe90` 的应用源码、共享包、构建脚本、资源和锁文件。Work Team 从这里构建个人办公页面和服务，读取资源页组件，并加载随源码附带的 Mobile Coder SDK。

在 Work Team 根目录执行 `./scripts/deploy setup` 会安装两个工作区的锁定依赖并构建项目。手动准备可依次运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm setup:work
pnpm build
```

安装和运行需要 Node.js 24 与 Bun 1.3.14+。模型、账号和可选的灵犀知识库凭据在本机配置。灵犀的 `LINGXI_APP_KEY` 可由桌面启动环境提供。

同步 MobileWork 时，按需更新这里的源码、资源与对应锁文件，并重新运行上述安装和构建命令。个人办公与团队执行器使用独立的运行入口，团队执行器的 Mobile Coder CLI 配置见[仓库首页](../README.md)。
