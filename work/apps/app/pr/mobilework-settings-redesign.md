# MobileWork 设置页面改版 PRD

> 分支目标：`main`（fork 基线）
> 记录时间：2026-07-07
> 状态：**已交付**(P1/P2/P3 均合入 `0710`,2026-07-07)。跟踪 issue #229,子任务 #230/#231/#232 均已关闭。
> 需求来源：`设置页面改版内容.md`
> 关联文档：`mobilework-settings-popup-changes.md`（弹窗化改造）、`mobilework-cognitive-memory.md`（记忆技能现状）、`mobilework-design-tokens.md`（token 规范）

---

## 1. 背景与目标

现有设置已是成熟的 MobileWork 白标实现（`apps/app/src/react-app/domains/settings/mobilework/`，状态驱动弹窗 + 12 个分区）。本次改版**以做减法为主**：裁剪导航与各分区冗余项，同时补齐 3 处新功能。

**硬约束（贯穿全文）**：每个按钮/开关必须具备**真实功能,不得 mock**。现有代码里被 `isMockUiEnabled()` 门控的假行,凡保留项需做实、凡砍掉项需连同门控清理。

**改版原则**（来自需求原文）：本 PRD 属「对现有内容的缩减」；凡**新增或改变现有功能**的点,均在 §4 单列为评审项(R1–R5)。

---

## 2. 导航裁剪(12 → 7)

`sections.ts` 的 `MW_SETTINGS_SECTIONS` 由 12 项裁到 7 项:

| 保留(7) | 移除(5) |
| --- | --- |
| `account` 账户管理 | `upgrade` 账户升级(已被 billing flag 门控) |
| `system` 系统设置 | `usage` 用量余额(已被 billing flag 门控) |
| `memory` 记忆 | `agent` 智能体设置 |
| `models` 模型 | `authorization` 系统授权 |
| `personalization` 个性化 | `data` 数据管理 |
| `software` 软件配置 | |
| `help` 帮助与反馈 | |

- `upgrade` / `usage`:已由 `VITE_MOBILEWORK_BILLING_ENABLED` 门控,billing 关闭时本就不显示,无需额外处理。
- `agent` / `authorization` / `data`:**评审 R1 已定 = 从导航移除、页面代码留存,择机折叠**。本次仅裁导航,三个 page 组件与其 lib 保留在树内不删,后续再决定折叠去处。

**改动文件**:`sections.ts`(裁 `MW_SETTINGS_SECTIONS` 与 `MwSettingsSectionKey` 联合类型)、`mw-settings-route.tsx`(裁 `PAGES` 映射与 import)、`LEGACY_SETTINGS_TAB_TO_MW`(旧路由重定向表指向被删分区的键需改指到保留分区,避免死链)。

---

## 3. 逐模块规格

### 3.1 账户管理 `pages/account.tsx`(重排布局 + 新登出流程)

**现状**:用户卡片 + 2 列 7 格信息栅格 + mock 手机号/登录记录行。

**目标**:
- **删**:信息栅格、mock 手机号/登录记录行(连同 `isMockUiEnabled()` 分支)。
- **卡片左侧**:头像独占一列;右列上下排「用户名称」+「查看明细」按钮。
- **查看明细**:点击唤起「账户明细」弹窗,把原信息栅格(账户ID/账户等级/登录状态/登录设备/默认工作空间/安全等级)迁入弹窗展示(数据均已真实,来自 `auth.account` + workspaces)。
- **卡片右侧「退出登录」按钮** → 确认弹窗:
  - 标题「确认登出」
  - 描述「登出后,进行中的任务将被暂停,是否确认登出」(原文「进行中的人物名」为笔误,修正为「任务」)
  - 右下角按钮:取消 / 确认登出
  - 「确认登出」逻辑:**① 先中止所有运行中会话**(遍历 store 中 running 的 session,调 SDK `session.abort`)→ **② `auth.logout()`** → **③ 回到登录页**。

**真实性**:`auth.logout()` ✅ 已存在(`auth-provider.tsx:180`);会话中止接 SDK abort,可行。

---

### 3.2 系统设置 `pages/system.tsx`(大幅精简 + 1 新增)

**现状**:约 14 行,含大量真实与 mock 混排。

**目标**:仅保留下列 5 行,**删除其余全部**(发送快捷键→迁至软件配置的「快捷键」;显示思考过程、使用情况分析、安全沙箱、默认执行模式、隐藏标题栏、连续聆听、移动端开关等一并删除;ASR/Seedance 按 R3 下沉,见下):

1. **语言**:选项仅留 `中文(简体)` + `English`(现渲染全部 10 种 `LANGUAGE_OPTIONS`,需收窄为 2 项)。接 `setLocale`,✅ 真实。
2. **字体大小**:档位「小 12px / 默认 14px / 大 16px」,作用域 = 任务列表 + 工作空间 + 对话 + 设置界面。现用 zoom scale 0.9/1.0/1.15(≈12.6/14/16.1),需改为**精确对齐 12/14/16px**(调整 `FONT_SIZE_SCALES` 或改绝对 px 驱动 `--openwork-font-size`)。✅ 真实。
3. **主题颜色**:保持不变。✅
4. **默认空间存储路径**:保留「更改」(`pickDirectoryPath`),**新增「打开文件夹」按钮**→ 走 `shell.openPath`(主进程 `__openPath` case 已存在于 `main.mjs:2791`,需补一条 preload bridge 暴露给渲染层)。✅ 可做实。
5. **🆕 窗口关闭行为偏好**(见评审项 **R2**):
   - 副标题「自定义关闭按钮响应逻辑,平衡平台驻留体验与系统资源占用」
   - 右侧下拉,文本显示当前项,选项:`最小化系统托盘`(默认)/ `直接退出应用`
   - 「最小化系统托盘」:最小化至托盘,后台持续运行
   - 「直接退出应用」:终止一切进程
   - **评审 R2 已定 = 本次实现真实托盘**,放 P2 阶段(需主进程改造,见 §4)。

**评审 R3 已定 = 下沉保留**:ASR(语音识别服务地址)、Seedance(短剧视频生成服务地址)是**真实配置项**,不删除,从「系统设置」移走后在「模型」或「连接器」模块保留配置入口(读写沿用现有 `asr-config` / `seedance-config` 的 scoped store,行为不变,仅换承载位置)。具体落点在实现时于两处择一,优先「连接器」(语义更贴近外部服务地址)。

---

### 3.3 记忆 `pages/memory.tsx`(**完全重写,禁止 mock——最高风险,见 R4**)

**现状**:mock。偏好仅写 localStorage,数量统计走 `MEMORIES` 假常量,且被 `isMockUiEnabled()` 门控;与 `cognitive-memory` 技能**未打通**(详见 `mobilework-cognitive-memory.md`)。

**目标(真实落盘 + 生成链路)**:
- **开关「生成对话记忆」**:
  - 标题「生成对话记忆」;副标题「在 MobileWork 对话会话缓存相关上下文信息,保障多轮对话连贯性」
  - 右侧 Switch:开=持续解析对话、自动生成/更新用户记忆摘要;关=停止新增(不再从后续对话提取)、**已生成历史保留、不自动删除**。
  - 开关须写入**被引擎真实消费的 pref**(非仅 localStorage)。建议:启用即把 `cognitive-memory` 技能安装到当前 workspace(复用 `installSkillPackage`)并把 memory-block 注入 `AGENTS.md`。
- **记忆预览卡片**:
  - 展示 AI 自动提炼的结构化记忆文本(工作背景、项目信息等)
  - 右侧标识「来自对话的记忆」+ 更新时间(如「1 天前从对话中更新」)
  - 数据源改为**真实读取** workspace 的 `MEMORY.md`(经 server 端解析接口)。
- **点击卡片 → 管理记忆弹窗**:查看完整详情,支持**手动编辑 + 删除**(真实文件写)。删除二次确认:
  - 标题「重置记忆」
  - 副标题「此操作将清空当前全部记忆,该操作不可恢复。」
  - 内容「若『生成对话记忆』处于开启状态,后续对话仍会生成新的记忆;如需彻底停用,请同时关闭记忆功能。」
- **每日整合逻辑**:基于全天累计对话素材,统一清洗、去重、结构化整合,生成一份精简规整的结构化摘要。需**真实的 LLM 摘要任务**(会话结束/每日触发,读当日消息产出摘要写回 `MEMORY.md`)。

**真实性/风险**:**评审 R4 已定 = 最小真实实现**。本次范围锁定「单份 `MEMORY.md` 摘要 + 手动编辑/删除 + 开关控制生成 + 会话结束触发一次增量摘要」,**不上**多层存储/衰减/反思/向量检索(`memorySearch` 依赖 clawdbot,MobileWork 默认不通,不在本次范围)。需 server 端最小接口:①`MEMORY.md` 读写/解析;②对话→摘要生成任务(调模型);③开关/编辑/删除落盘。放 P3 排期。

---

### 3.4 模型 `pages/models.tsx`(删供应商区 + 3 处增强)

**现状**:含 `ProviderSection`(模型供应商连接) + 本地配置文件 + 已保存模型(add/edit 两个独立弹窗)。models.json 读写已真实。

**目标**:仅保留「本地配置文件」「已保存模型」两区。
- **删** `ProviderSection`(**评审 R5 已定 = 按需求删除**;可视化连/断供应商流程随之下线)。
- **本地配置文件**:
  - 描述保留「管理写入到 `./mobilework/models.json` 的本地自定义模型配置」
  - 点击 `./mobilework/models.json` → **弹窗显示该 JSON 原文,支持弹窗内编辑保存**(读真实文件内容;保存前做 JSON 校验,再经 `saveModels` 落盘 + 触发已启用模型重新注册)。🆕 新增 JSON 编辑弹窗。
- **已保存模型**:
  - 删除按钮加**二次确认弹窗**:标题「删除模型」,描述「确认删除 xx 模型吗」,按钮 取消 / 删除。
  - **添加、修改共用一个组件**:现为 `AddModelDialog` + `EditModelDialog` 两个,合并为单组件(`mode: "add" | "edit"`)。
  - **添加/修改弹窗-提供商改下拉框**:内置中国模型提供商,**按厂商分组**(需建 provider 目录常量);另提供「自定义」项,选中后在提供商输入框下方展开「接口地址」URL 输入框,供用户自填 url。

**真实性**:models.json 读写 ✅ 已真实,主要为前端改造,风险可控。

---

### 3.5 个性化 `pages/personalization.tsx`(精简到 2 项)

**现状**:含默认工作空间、首页场景排序、基本风格和语调、自定义指令、交易分析并发上限、界面自定义。

**目标**:仅保留「基本风格和语调」「自定义指令」。
- **删**:默认工作空间、首页场景排序、交易分析并发上限、界面自定义(`ShellCustomizationView`)。
- **基本风格和语调**:改为行布局,**选择器放在右侧**。接 `agentTone` pref,✅ 真实。
- **自定义指令**:输入框改**草稿态**,右侧新增「保存」按钮——用户编辑完成点保存才 `setPrefs` 生效,并 toast「保存成功」(现为输入即存)。✅ 真实。需确认 `customInstruction` 已被 `personalization-system-prompt.ts` 消费入系统提示。

---

### 3.6 软件配置 `pages/software.tsx`(合并版本卡 + 新快捷键)

**现状**:独立 `UpdateRow` 卡 + `VersionInfoCard` + 开机启动 + mock 快捷键/插件安全检测 + 运行时诊断 + `EngineAdvancedSections`(环境变量/高级)。

**目标**:仅保留「版本信息」「开机启动」「快捷键」「运行时诊断」。
- **删**:独立 `UpdateRow` 卡、`EngineAdvancedSections`、插件安全检测。
- **版本信息**:
  - 弱化「复制版本」按钮的视觉强度。
  - 把原独立卡的「检查更新」按钮**并入版本卡**,放在「复制版本」按钮右侧。
  - 最新版 → 按钮「检查更新」,点击 toast「已是最新版本」;非最新 → 按钮「更新并重启」,点击直接更新最新版本。✅ updater 已真实。
- **开机启动**:✅ 已真实(`loginItemSettings`)。
- **🆕 快捷键**:标题「快捷键」,副标题「快捷键设置」,右侧「编辑」→【快捷键设置】弹窗:
  - 每条 = 功能名称 + 快捷键输入框(mac / win 两列):
    | 功能名称 | mac | win | 应用场景 |
    | :--: | :--: | :--: | :--: |
    | 新建任务 | ⌘Q | Ctrl+Q | 应用内呼出 |
    | 发送消息 | Enter / ⌘Enter 二选一 | Enter / Ctrl+Enter 二选一 | 对话输入框发送触发键 |
  - 操作:取消(丢弃本次全部修改并关闭)/ 保存(覆盖全局快捷键配置并持久化)。
  - **真实性**:两条均为**应用内键位**(非 OS 全局)。`sendMessageShortcut` pref 已存在;「新建任务」加渲染层 keydown handler 即可。现 `shortcuts-dialog.tsx` 为只读,需改为可编辑并接 pref。风险可控。⚠️ `⌘Q` 系统级为退出,用作应用内新建任务需拦截,评审注意冲突。
- **运行时诊断**:✅ 已真实(`DiagnosticsDialog`)。

---

### 3.7 帮助与反馈 `pages/help.tsx`(精简到 2 项)

**现状**:问题反馈 + 帮助文档 + 更新日志。

**目标**:仅保留「帮助文档」「更新日志」。
- **删**:问题反馈。
- **帮助文档**:点「打开」-> 经外部浏览器打开云端文档 portal(`/plugins/portal/useageDoc.html`,无需授权)。
- **更新日志**:保留。✅ 真实(`ChangelogDialog`)。

---

## 4. 评审项(已确认)

| 编号 | 事项 | 影响 | 决议(2026-07-07) |
| --- | --- | --- | --- |
| **R1** | 移除的 `authorization`(OS 授权)/`data`(数据恢复)/`agent` 含真实功能 | 直接删会丢失真实能力 | ✅ **移除导航、代码留存,择机折叠** |
| **R2** | 🆕 窗口关闭「最小化托盘/直接退出」需 Electron 新建 Tray + 拦截 close | 主进程新功能 | ✅ **本次实现真实托盘,放 P2** |
| **R3** | ASR / Seedance 服务地址精简后是否保留入口 | 影响语音输入 / 短剧专家可配置性 | ✅ **下沉保留**,优先「连接器」模块承载 |
| **R4** | 🆕 记忆真实化 | 工作量最大、跨端 | ✅ **最小真实实现**(单份 MEMORY.md),放 P3 |
| **R5** | 模型删除「供应商连接区」 | 丢失可视化连/断供应商 | ✅ **按需求删除** |

**R2 实现要点**:当前 `apps/desktop/electron/main.mjs` 无 `Tray`;`window-all-closed` 仅非 mac 退出。需 ① 创建托盘图标 + 菜单;② 拦截主窗口 `close`,按 pref 决定 `hide()` 到托盘或 `app.quit()`;③ pref 经新 bridge 下发主进程。

**R4 最小真实实现建议**:范围锁定「单份 `MEMORY.md` 摘要 + 手动编辑/删除 + 开关控制生成 + 会话结束触发一次增量摘要」,先不上多层存储/向量检索(`memorySearch` 依赖 clawdbot,MobileWork 默认不通)。需 server 端:①`MEMORY.md` 读写/解析接口;②对话→摘要生成任务(调模型);③开关/编辑/删除落盘 API。

---

## 5. 分期计划(已交付)

- **P1（纯前端做减法,低风险)** — ✅ 已交付,PR #234(#230)
  导航裁剪(§2)、账户布局 + 登出流程(§3.1)、系统设置精简 + 打开文件夹(§3.2 除 R2)、个性化精简 + 保存态(§3.5)、帮助 toast(§3.7)、模型删供应商 + 二次确认 + 合并弹窗 + 提供商下拉 + JSON 编辑弹窗(§3.4)、软件版本卡合并(§3.6 除快捷键)。
- **P2（新增功能,需主进程)** — ✅ 已交付,PR #235(#231)
  窗口关闭托盘(R2,Electron 主进程 Tray + close 拦截)、快捷键设置弹窗做实(§3.6 快捷键,应用内键位录制 + 发送键)。
- **P3（记忆真实化)** — ✅ 已交付,PR #236(#232)
  按账号 scoped store 落盘 + 临时会话 LLM 摘要 + `session.idle` 自动增量 + 编辑/删除/重置(R4 最小真实实现;不含多层存储/衰减/反思/向量检索)。

> **真机验收待办**:三期的真实交互需在本地 `pnpm dev`(Electron + opencode + 已配模型)复核——登出中止会话、字体档位像素、打开文件夹、托盘关闭/恢复、快捷键录制生效、记忆生成/自动触发/编辑重置。headless 环境无法覆盖,各 PR 已如实注明。

---

## 6. 影响文件清单

### 修改
| 文件 | 改动要点 |
| --- | --- |
| `settings/mobilework/sections.ts` | 裁 `MW_SETTINGS_SECTIONS` / `MwSettingsSectionKey` 至 7 项;修 `LEGACY_SETTINGS_TAB_TO_MW` 死链 |
| `settings/mobilework/mw-settings-route.tsx` | 裁 `PAGES` 映射与 import |
| `settings/mobilework/pages/account.tsx` | 重排布局 + 查看明细弹窗 + 登出确认(中止会话 + logout) |
| `settings/mobilework/pages/system.tsx` | 精简至 5 行;语言收窄;字体档位对齐 12/14/16;打开文件夹按钮;🆕 窗口关闭偏好 |
| `settings/mobilework/pages/memory.tsx` | 完全重写(接真实记忆) |
| `settings/mobilework/pages/models.tsx` | 删供应商区;JSON 编辑弹窗;删除二次确认;add/edit 合并;提供商下拉 + 自定义 URL |
| `settings/mobilework/pages/personalization.tsx` | 精简至 2 项;语调右置;自定义指令草稿态 + 保存 |
| `settings/mobilework/pages/software.tsx` | 版本卡合并检查更新;🆕 快捷键;删环境变量/高级/插件检测 |
| `settings/mobilework/pages/help.tsx` | 删问题反馈;帮助文档改 toast |
| `settings/mobilework/components/shortcuts-dialog.tsx` | 改为可编辑「快捷键设置」弹窗 + 接 pref |
| `domains/connectors/*`(R3 落点) | ASR / Seedance 服务地址配置从系统设置下沉至此,读写沿用 `asr-config` / `seedance-config` |

### 新增
| 文件 | 说明 |
| --- | --- |
| `settings/mobilework/components/account-detail-dialog.tsx` | 账户「查看明细」弹窗 |
| `settings/mobilework/components/logout-confirm-dialog.tsx` | 登出确认弹窗(或复用通用确认组件) |
| `settings/mobilework/components/models-json-editor-dialog.tsx` | models.json 原文编辑弹窗 |
| `settings/mobilework/content/model-providers.ts` | 内置中国厂商分组目录常量 |
| Electron 主进程(R2) | Tray 创建 + close 拦截 + 关闭偏好 bridge |
| Server 端(R4) | `MEMORY.md` 读写/解析 + 对话摘要生成任务 API |

### 清理
- 各页面内 `isMockUiEnabled()` 门控的假行,凡对应功能被删除者一并移除。

---

## 7. 验收标准

- [ ] 左栏仅显示 7 项,旧 `/settings/*` 深链不产生死链。
- [ ] 账户:查看明细可见真实账户信息;确认登出会先停运行中会话再回登录页。
- [ ] 系统设置:语言仅 2 项;字体档位实测 12/14/16px 生效于任务/工作空间/对话/设置;打开文件夹按钮真实唤起系统目录;窗口关闭偏好真实改变关闭行为(R2)。
- [ ] 记忆:开关真实控制生成;预览卡片来自真实 `MEMORY.md`;编辑/删除真实落盘;删除二次确认文案与需求一致(R4)。
- [ ] 模型:JSON 弹窗可编辑保存并生效;删除二次确认;add/edit 同组件;提供商下拉分组 + 自定义 URL 可用。
- [ ] 个性化:语调右置;自定义指令点保存才生效并 toast。
- [ ] 软件配置:版本卡内检查更新/更新并重启按状态切换;开机启动真实;快捷键弹窗可编辑并保存生效;运行时诊断可打开。
- [ ] 帮助:帮助文档点「打开」直接打开云端文档 portal(无需登录);更新日志可查看。
- [ ] 全程无 mock 按钮(P1/P2 范围内);`pnpm typecheck` 通过。
