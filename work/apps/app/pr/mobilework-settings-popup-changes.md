# 设置「弹窗化」改造 变更记录

> 分支：`feat/mobilework-settings`（基线提交 `7f01566e feat(mobilework): 设置中心高保真重构`）
> 记录时间：2026-06-12
> 状态：**阶段 C 已完成**（已从「路由式弹窗」重构为「纯状态驱动弹窗」，对齐「添加工作区」+ 号弹窗）

---

## 1. 背景与目标

PR #37 已落地高保真「设置中心」（12 个设置页 + 设置菜单）。本次迭代解决的核心问题：

1. **修复编译报错**：`app-root.tsx` 中 `MwSettingsRoute` 被重复 import、`/settings/mw/*` 路由被重复注册，导致 `Identifier 'MwSettingsRoute' has already been declared`。
2. **设置从「整页路由」改为「弹窗」**：进入设置应是浮层覆盖在当前页之上，而不是跳转到新页面。
3. **遮罩层毛玻璃效果**。
4. **消除进入/退出时整页闪烁**。
5. （进行中）**改为纯状态驱动弹窗**：进入设置不再走路由 / 不产生历史项 / 当前页完全不动。

---

## 2. 演进过程（三个阶段）

### 阶段 A：修复重复声明（已完成）
- `app-root.tsx`：删除重复的 `MwSettingsRoute` import 与重复的 `/settings/mw/*` 路由块。

### 阶段 B：路由式弹窗（已落盘，将被阶段 C 取代）
采用 react-router 的 **background-location** 浮层模式：
- 打开设置时把"当前页面"记录到 `location.state.background`；主路由表继续渲染该背景页，设置浮层叠加其上。
- 遮罩改毛玻璃：`bg-black/20 backdrop-blur-md backdrop-saturate-150`。
- 关闭用 `navigate(-1)` 回退（避免 push 新历史项导致背景页重渲染/闪烁）。
- 加入入场动画 `animate-in fade-in-0 zoom-in-95`。

**遗留问题**：即便视觉是浮层，"进入设置"本质仍是一次路由跳转（push `/settings/mw/...`），仍属于「进入新页面」。用户要求改为纯状态驱动，并去掉入场动画。

### 阶段 C：纯状态驱动弹窗（已完成）
- 新建 `settings-ui-store.ts`（zustand）：`open` / `section` / `openSettings()` / `closeSettings()` / `setSection()`。
- `mw-settings-route.tsx` 重写为 `MwSettingsModal`：读 store、去掉 `useNavigate/useLocation/useParams`，外壳改用 **Base-UI `Dialog` 原语**（与「添加工作区」+ 号弹窗同一套），自带 Esc/点遮罩关闭/焦点锁/滚动锁，删掉手写 keydown 监听；分区切换改 `setSection(key)`。
- 设置浮层常驻 AppRoot 顶层 `<MwSettingsModal/>`，靠 `open` 显隐；旧引擎 `SettingsSurface headless` 仅在 `open` 时挂载。
- 旧引擎已确认使用内部状态（`embeddedPath`）解析视图，不依赖 `/settings/mw` URL，可安全脱离路由全局挂载。
- 所有入口改为调用 `openSettings(section)`，不再 `navigate`。
- `/settings/mw/*` 路由替换为轻量 deep-link shim `MwSettingsDeepLink`：打开 modal 后 `Navigate` 回 `/session`，兼容外链与 `/settings/*` 旧重定向表。
- 遮罩毛玻璃保留（`DialogOverlay` 加 `backdrop-blur-md backdrop-saturate-150`）；去掉入场/出场动画。

---

## 3. 本次涉及文件

### 新增
| 文件 | 说明 |
| --- | --- |
| `react-app/domains/settings/mobilework/settings-ui-store.ts` | 状态驱动弹窗的 zustand store（阶段 C，已创建） |
| `react-app/domains/settings/mobilework/engine-context.tsx` | （上一阶段）桥接旧引擎 wiring 给 mw 页面的 `SettingsEngineProvider` |

### 修改（设置弹窗相关）
| 文件 | 改动要点 |
| --- | --- |
| `react-app/domains/settings/mobilework/mw-settings-route.tsx` | 弹窗主体；当前为 background-location 版本，**待改为状态驱动 `MwSettingsModal`** |
| `react-app/shell/app-root.tsx` | 修复重复声明；加入 background-location overlay；**待改为全局挂载 modal** |
| `react-app/shell/primary-nav.tsx` | 设置/模型入口带 `background`；**待改为 `openSettings`** |
| `react-app/shell/app-menu.tsx` | 原生菜单"打开设置"带 `background`；**待改为 `openSettings`** |
| `react-app/shell/control/control-provider.tsx` | 命令面板 4 个 MW 设置项 `openSettingsPopup`；**待改为 `openSettings`** |
| `react-app/shell/new-providers-toast.tsx` | 跳转 `/settings/mw/models`；**待改为 `openSettings("models")`** |

### 修改（上一阶段 P1/P2 迁移，已在 worktree 内、未提交）
- `react-app/shell/settings-route.tsx`：旧引擎新增 `headless` 模式 + `SettingsEngineProvider`。
- `react-app/domains/settings/mobilework/pages/{system,software,models,authorization,personalization,help}.tsx`：接线真实功能（主题/语言/更新/环境变量/高级/供应商/授权文件夹/外链等）。

### 其它（与本任务无关、worktree 内既有未提交改动）
- `package.json`、`scripts/fix-electron.mjs`：打包/electron 修复相关。

---

## 4. 待办（阶段 C 收尾）

- [x] `mw-settings-route.tsx` → `MwSettingsModal`（+ `MwSettingsDeepLink`）：读 store，去路由 hooks，去动画，外壳用 Base-UI Dialog。
- [x] `app-root.tsx`：全局挂载 `<MwSettingsModal/>`；移除 background-location overlay；`/settings/mw/*` 改为 deep-link shim（打开 modal 后回到 `/session`）以兼容外部直链。
- [x] 入口改 `openSettings`：primary-nav / app-menu / control-provider / new-providers-toast。
- [x] `settings-ui-store.ts`：修掉 `openSettings(undefined)` 的类型错误（undefined 守卫）。
- [x] `typecheck` 校验（见 §5）。
- [ ] 本地 `pnpm dev` 验证：进入/退出无闪烁、当前页不动、毛玻璃遮罩、Esc / 点遮罩关闭（沙箱内无法跑 Electron，需本地复核）。

---

## 5. 校验记录

- `tsc -p apps/app/tsconfig.json --noEmit`（绕过 prebuild 的 ui 构建，该构建在本机因 esbuild 版本不匹配失败，与本改动无关）：**本次接线的 7 个文件零错误**。
  - 仓库内其余 tsc 报错均与本任务无关：`markdown.tsx`/`sonner.tsx`/`vite.config.ts` 与 `main` 无 diff（React19/esbuild 环境既有问题）；`app-shell-layout.tsx`（引用缺失的 `BRAND_HOME_BG_SRC`/`homeSurfaceActive`）为无人 import 的孤儿死代码，来自 worktree 复制残留。
- 项目无 eslint CLI 配置（靠 tsc + harness ReadLints）。
- 运行期录屏：需本地 `pnpm dev`（沙箱内无法运行 Electron）。
