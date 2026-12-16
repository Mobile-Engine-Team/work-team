# apps/app — `@mobilework/app`

本模块是 React/Vite 渲染端，承载实际的 MobileWork 用户界面，由 Electron 桌面壳（`apps/desktop`）加载，也可以独立构建为网页应用（`build:web`）。通过 `@opencode-ai/sdk/v2/client` 与服务端通信，消费会话、提示词、SSE `/event` 事件流、待办和权限接口。

根目录约定（仅使用 pnpm、禁止 `any`、最小变更、白牌要求）见根 `AGENTS.md`，在此同样适用。

## 界面架构（`src/react-app` —— MobileWork 外壳）

实际入口为 `index.html` 引用的 `src/index.react.tsx`，挂载 `react-app/shell/app-root.tsx`。MobileWork 界面开发在较新的 **`react-app/`** 目录中进行；旧 `src/app/` 目录仍提供 `react-app` 引用的共享 `lib`、`theme`、`utils`、`i18n`。详见 `src/react-app/ARCHITECTURE.md`。

- `react-app/shell/`：应用壳，包含路由（`module-routes.ts`、`app-root.tsx`）、导航（`primary-nav.tsx` 遗留无消费者，生效导航是 `module-nav.tsx`）、布局（`module-layout.tsx`）、启动和运行时装配，以及 `brand.ts`。信息架构定义在 `MODULE_ROUTES`：任务/专家/知识库/案例库/自动化/管理者视图 + 设置；「任务」复用 `/session` 上已有的会话体验。「事项汇聚」入口已停用（2026-09）：侧边栏入口移除，`/inbox` 深链重定向回 `/session`，`domains/inbox/` 页面暂保留在树内但不可达。
- `react-app/domains/<name>/`：功能域，包括体量最大的聊天/任务域 `session`，以及 `auth`、`skills`、`connectors`、`experts`、`automation`、`console`、`connections`、`settings`、`cloud`、`onboarding`、`workspace`、`explore`、`files`、`projects`、`shared`。
- `react-app/kernel/`：跨域上下文与状态，包括 SDK、同步、本地/服务端上下文提供者、Zustand `store.ts`、`selectors.ts` 和平台抽象。
- `react-app/infra/`：TanStack Query 的 `query-client.ts`。
- 桌面端采用 `HashRouter`，网页端采用 `BrowserRouter`，见 `index.react.tsx`。

## MobileWork 品牌规范

- **包作用域**：本包为 `@mobilework/app`（与 `@mobilework/desktop` 并列为仅有的两个 `@mobilework/*` 包）。修改某个包的 `name` 时，必须同步该包所有 `pnpm --filter` 引用（根脚本 + `apps/desktop/scripts/*`），否则 `pnpm dev` / `build` 会匹配不到任何项目。
- **设计来源**：`MobileWork_Prototype/`（HTML 原型，PRD V1.1）以及中移信息设计规范 MasterGo 高保真设计稿。品牌改造通过 shadcn/Base UI 的**变量层**（CSS 变量）接入，不直接导入原型 CSS。品牌色为 **`#1890FF`**（中移信息设计规范「蓝/C1/品牌色」），渐变为 `135deg #1890FF→#45A6FF`。
- **设计变量（硬性 —— 唯一事实来源）**：所有颜色/字体/间距基础量统一定义在 **`src/app/index.css`**（`--mw-*` / `--dls-*` 变量中心），说明见 **`pr/mobilework-design-tokens.md`**。新界面**必须消费变量** —— Tailwind `primary`/`text-dls-*`，或任意 `var(--mw-brand)` / `var(--mw-gray-1)` / `var(--mw-divider)` / `var(--mw-row-active-bg)` 等 —— 且**不得**散落内联原始色值（`#1890FF`、`#121314` …）。要改调色板只编辑变量中心一处，不要改调用点。目前约 20 个 `.tsx` 文件仍有旧硬编码 `#1890FF`/`#0052D9`（已知债务，逐步迁移）；不得继续新增，改动到相关字面量时优先改为变量。
- **分期产品化**（提交格式 `feat(mobilework): Phase N …`）：仅存在于原型的新功能（专家、自动化、知识、控制台）先以 **mock-first** 方式落地 —— 本地常量 / 假存储 / 假定时器 —— 并预留接真实服务端 API 的接缝。不要假设某个 MobileWork 专属页面已有真实后端；先确认它是否仍是 mock。
- **品牌改造 PRD**：`pr/mobilework-desktop-redesign.md` 与 `pr/mobilework-desktop-phases.md`（中文撰写）是权威规划；大范围界面改动前先查阅。
- **国际化**：`src/i18n/` 支持 10 种语言，MobileWork 默认 **zh（简体中文）**。`t(key, params)` 负责翻译与复数（`Intl.PluralRules`）。新增用户可见文案必须走 `t()` 约定，不得直接写字符串字面量。
- **桌面端默认关闭浏览器拼写检查（spellcheck="false"）**：`index.html` 的 `<body>` 上设置 `spellcheck="false"`。理由：1) MobileWork 渲染大量技术性内容（产品错误码如 `MW101050060`、版本号、JSON 段、JWT 串、base64 等），Chromium 内置 spellcheck 会对它们打红下划线（误报）；2) AI 改写/补全（`prompt-enhancement`）承担英文辅助职责，原生 spellcheck 不再必要；3) 屏幕阅读器不依赖 `spellcheck` 属性，不影响可访问性。单元素如需开启拼写检查，在该元素上单独加 `spellCheck={true}`，祖先关闭不会阻断（HTML 规范：spellcheck 默认值逐元素继承，元素自身属性可覆盖祖先）。

## 技术栈

Vite 6 + React 19（通过 pnpm `catalog:`）+ TypeScript，Tailwind 4（`@tailwindcss/vite`），TanStack Query，Zustand，react-router-dom 7，Base UI/shadcn（`components.json`），react-compiler Babel 插件。不使用 vitest。

## 常用命令

```bash
pnpm dev              # MOBILEWORK_DEV_MODE=1 vite（通常由仓库根目录作为桌面应用的一部分运行）
pnpm build            # vite build
pnpm typecheck        # tsc --noEmit
pnpm bump:fix|major|minor|set   # productVersion（MW-Vx.y.z）与 semver 各包版本同步 bump（scripts/bump-version.mjs）
```

- **`packages/ui` 会先被重建** —— 由 `prebuild` / `prebuild:web` / `pretypecheck` 触发：改动 `packages/ui` 无需手工步骤，但构建/类型检查耗时会增加。
- 根 `package.json` 通过 `pnpm --filter @mobilework/app` 转发多个 `test:*` 脚本。
- **按环境构建**：`build` 走 `scripts/build.mjs`，按 `MOBILEWORK_ENV=prod|uat` 选 Vite mode——缺省/`prod` → `--mode prod` 加载 `.env.prod`；`uat` → `--mode uat` 加载 `.env.uat`（两份都是完整配置，互不加载；个人覆盖用 gitignored 的 `.env.<env>.local`）。非法值 fail fast。与 `apps/desktop` 的 `.env.prod`/`.env.uat`（`desktop-env-file.cjs`）同名对齐，`electron-build.mjs` 调 `pnpm --filter @mobilework/app build` 时透传 `MOBILEWORK_ENV`。`build:web`（Vercel 部署）不经此分流，固定 `--mode prod`。`pnpm dev`（mode=development）加载 `.env.development`（复制自 `.env.uat`；个人覆盖用 gitignored 的 `.env.development.local`——它优先于 `.env.local`，dev 下的个人覆盖别放 `.env.local`）。

## 测试入口（三种执行方式，异构）

- `test:health`、`test:sessions`、`test:events`、`test:todos`、`test:permissions`、`test:session-switch`、`test:fs-engine`、`test:local-file-path`、`test:browser-entry` 等：普通 **Node 脚本**（`node scripts/*.mjs`）。
- `test:session-bundle`、`test:issue-report` 等：**Bun 执行脚本**（`bun scripts/*.ts`）。
- `test:remote-diagnostics`、`test:workbench-store`、`test:settings-i18n` 等：**`bun test`** 执行 `scripts/*.test.ts` 单元测试。
- 聚合入口：`test:refactor`（类型检查、健康检查、会话检查）、`test:e2e`。
- `tests/`（33 个 `*.test.ts(x)` 文件）目前**没有统一接入脚本**——添加文件前先确认它预期怎么跑。

## 其他目录说明

- `pr/`：历史需求文档（以中文 `mobilework-*.md` 为主），仍是品牌改造的权威规划文档。**新增需求文档按根 `AGENTS.md` 约定放入 `docs/prd/`。**
- `overlay.html` / `src/overlay/`：菜单覆盖窗口入口。
- `vercel.json`：网页部署配置。

冷热会话（引擎实例释放与配置写入收口）：渲染层不得调用 SDK 的 instance.dispose、config.update、global.dispose、global.config.update、project.initGit 与 worktree 变更；服务商授权与配置失效经注入的 `requestEngineReload(workspaceId, { mode: "defer" })`，服务商启用状态经服务端项目配置写入（`ensureProjectProviderDisabledState`）。「生成对话记忆」的整理会话带 `x-mw-session-directory-source`（来源会话 id）创建，复用来源会话的目录——不再每次生成都新建产物目录并唤醒一个实例；创建后必须用引擎返回的 `session.directory` 作为等待器与删除的目录（`workspaceRoot` 会打到另一个实例）。见 ../../docs/designs/cold-hot-session-port.md。

聊天模型 catalog 可经 `models:listNativeCatalog` 补充当前运行环境显式配置的原生 OpenAI OAuth 与 `zhipuai-coding-plan` API 认证展示项；不得并入设置页的 `models:list`、凭据或投影，也不得为展示唤醒引擎，发送前仍须完成独立 runtime 校验（见 `docs/designs/cold-hot-session-port.md` §3.15.1）。
