# 渲染基础源码

`src/` 是浏览器和桌面插件共用的组件、样式、国际化和工作台基础；`vendor/` 只保留构建或类型检查实际引用的 Multica TypeScript SDK 与共享模块。它们从 MobileWork 冻结客户端 `dbf36f4d2a9b69779c18cb5fec22ce3ee6302a69` 的源码快照迁入，并保留[上游许可](LICENSE)；Multica 的许可和 NOTICE 随插件的第三方声明一起输出。这里不是整个 V2 客户端，不包含其构建环境、账号、供应商二进制或运行凭据。

构建直接使用仓库的 `pnpm-lock.yaml`。SDK 文件上传使用 Host 的传输接口，这个适配在源码中维护，不再在打包时修改上游文件。`assets/` 和 `guides/` 是产品实际使用的资源；历史设计原型在 `docs/design/`，运行与编译均不需要启动原型。
