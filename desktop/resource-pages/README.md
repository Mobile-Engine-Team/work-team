# 原生资源页面

`domains/` 是从父目录 `work/apps/app/src/react-app/domains/` 迁入的技能、工具及其依赖，共 48 个源码文件。原版业务组件保持原样，版本和逐文件校验和见 `source-manifest.json`。

`native-page.tsx` 把 `SkillsTabContent`、`ConnectorsTabContent` 直接挂载到当前工作台的 React 树中，共用路由和查询上下文。页面使用宿主的资源导航、搜索栏、浅色主题；不加载 `AppRoot`、专家模块总导航、iframe 或资源 BrowserView。

`adapters/` 只处理集成边界：子页标题移除原 work 壳的侧栏与新建任务按钮；账号上下文去掉个人办公自动化调度器；路由把技能试用、创建草稿交回个人办公；本地图片在构建时内联；桌面服务通过私有的 `__WORK_RESOURCES_DESKTOP__` 和 `__WORK_RESOURCES_BRIDGE__` 调用。个人办公继续使用自己的预加载桥与渲染环境，资源页不会修改它的侧栏状态或布局。

资源组件随 `pnpm build` 编入 `ui-workspace-shell`。共享源码按 `scripts/resource-source-resolver.mjs` 的规则解析，宿主类型接口为 `native-page.d.ts`。开发环境仍需父目录 `work` 的共享组件、服务源码和依赖；迁移源码的版权许可沿用原仓库。

`desktop/personal-shell/` 单独覆盖个人办公的两个明确需求：固定浅色主题，以及窄窗口下可展开的弹出式侧栏。它不修改会话、模型、任务或消息逻辑。
