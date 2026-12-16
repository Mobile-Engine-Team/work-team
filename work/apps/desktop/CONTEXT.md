# 桌面上下文

桌面层拥有本机进程、窗口、可信 IPC 与安装包资源的管理职责。渲染层经预加载桥调用；模型和技能不能直接取得宿主私有凭据。

## 公众版范围

- 系统产品身份由 `electron/app-identity.cjs` 按渠道派生，应用内品牌由渲染层品牌模块提供。
- `electron/runtime.mjs` 管理内嵌服务端与引擎，`electron/main.mjs` 装配窗口、可信调用与退出清理。
- 公众版已于 2026-11-02 移除流程录制专家、录制宿主、录制面板、调用证明、回调服务与平台供应资源；不再有录制授权、录制租约或录制结束续接流程。
- 浏览器自动化服务仍由主进程装配；语音输入、快捷键录入不属于此次删除范围。
- 退役专家入口隐藏，但不自动删除用户保存的个人文件与会话。

## 历史设计

录制能力的旧信任边界、供应资源规则与未完成的实机验收，仅用于追溯，不代表现行产品契约：

- [桌面录制边界](docs/adr/0001-windows-recorder-local-control-boundary.md)
- [完整集成设计](../../docs/designs/windows-recorder-mobilework-integration.md)

其他现行约定见 [AGENTS.md](AGENTS.md)，通用术语见根目录 [GLOSSARY.md](../../GLOSSARY.md)。
