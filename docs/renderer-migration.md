# 冻结桌面渲染器的迁移与重建

产品通过 DSH 装配五个浏览器模块。工作区壳注册根页面，挂载本人会话、React Query、HashRouter 和工作台。项目和蓝图使用同一工作区作用域。任务、收件箱、小队、成员与智能体分别通过 `workbench.page` 槽注册。侧栏与深链均根据本次 DSH 装配定位页面。构建后的 .app 从自身资源加载这些模块。

| 层 | 实现与复核入口 |
|---|---|
| 壳及页面装配 | [壳入口](../packages/ui-workspace-shell/client.jsx)、[作用域](../packages/ui-workspace-shell/views/pages.tsx)、[任务](../packages/ui-tasks/client.jsx)、[收件箱](../packages/ui-inbox/view.tsx)、[小队](../packages/ui-squads/client.jsx)、[成员与智能体](../packages/ui-members/client.jsx) |
| 冻结页面与控件 | 工作区、任务、成员、项目、结论及蓝图组件在[团队域](../packages/ui-workspace-shell/views/team)。界面正文、附件、语义控件和中文输入行为随相应组件保留。工作台的回答、依据、A2UI 和隔离的旧布局 worker 在[工作台域](../packages/ui-workspace-shell/views/workbench)。逐控件条件见[行映射](migration-evidence/controls.md)。 |
| 登录与跨页同步 | [密码登录](../packages/ui-workspace-shell/views/team/password-auth.ts)通过 Host 写入会话。浏览器在 sessionStorage 存当前登录标记，Multica JWT 由 Host 保管。工作台草稿的本地键包含账号、工作区、对话；[工作区上下文](../packages/ui-workspace-shell/views/team/client.tsx)订阅 Host 转发的事件，按变更失效相应查询。 |
| 上传、下载及异步回答 | [传输适配](../packages/ui-workspace-shell/views/team/request-transport.ts)与 [Host 路由](../packages/multica-host/transport.js)转发请求、字段、状态码及响应类型。文件上传复用 SDK 的 multipart 结构，下载读取后端文件字节。回答进度按 [SSE](../packages/ui-workspace-shell/views/workbench/api.ts) 消费。 |
| 本机及远端 | [执行端适配](../packages/ui-workspace-shell/views/team/desktop.ts)通过 Host 提交操作；当前用户、执行端凭据和系统对话框由执行桥处理。SSH 表单预填当前 Multica 地址。真实付费生成与外部 SSH 按 D-08 暂缓。 |

## 重建

在产品目录运行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm check:types`。构建使用 [仓库内的渲染基础源码](../desktop/renderer/README.md)以及根目录锁文件，不读取冻结 checkout。插件各自生成 `dist/client.js` 和 `dist/THIRD-PARTY-NOTICES.txt`。桌面启动器和浏览器共同加载这些插件。
