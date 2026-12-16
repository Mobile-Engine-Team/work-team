# AGENTS.md

本文件是仓库内智能体与开发约定的唯一权威来源。`CLAUDE.md` 必须是本文件的完全副本并保持同步。模块专属规则放在各子目录的 `AGENTS.md` 中（见[仓库布局](#仓库布局)）；在对应子树内，更具体的规则优先。修改任何 `AGENTS.md` 所记载的约定时，必须在同一变更中同步该文件。

**所有开发工作必须完整遵循 `docs/development-guidelines.md`。** 将其视为本文件的必读配套规范：开始开发前阅读，并在整个过程中遵守。

## 项目说明

MobileWork 是中国移动智能办公平台，是用于运行智能体工作流、技能和 MCP 的本地优先桌面应用。底层由 **OpenCode 驱动**，OpenCode 的能力均可通过 MobileWork 使用。应用是 MobileWork/OpenCode 服务端 API 的薄客户端，应优先消费服务端端点，不在 UI 中另建同类行为。

### MobileWork 分支（先读）

当前仓库是将 OpenWork 重塑为 **MobileWork的白牌分支**，这是当前主线工作，也是所有 UI 任务的首要背景。

- **分支 / PR 目标：** 本分支的基线为 **`main`**；功能分支从它创建，PR 指向 **`main`**。
- **白牌硬约束：** UI **不得展示引擎名称** OpenWork / OpenCode / Cowork。只替换用户可见字符串和资产；内部包名、npm 作用域（`@openwork/*`、`@openwork-ee/*`）、环境变量（`MOBILEWORK_*`）及其他技术标识符保持原样。局部例外（`@mobilework/*` 包作用域、IPC 通道名、窗口事件常量、`openwork://` URL 协议）见 `apps/app/AGENTS.md` 与 `apps/desktop/AGENTS.md`。
- 产品身份的唯一权威来源是 **`apps/app/src/react-app/shell/brand.ts`**（`PRODUCT_NAME`、品牌颜色令牌、`.mobilework` 配置目录）。从这里读取品牌字符串与颜色，不要硬编码。

### 核心理念

- **本地优先，可接云端：** 在本机一键运行，需要时连接云端工作流。
- **优先消费服务端：** 应用使用 MobileWork 服务端能力，不重复实现。
- **可组合、可独立使用：** 支持桌面应用、消息连接器和服务端模式；OpenCode 的能力均可通过 MobileWork 使用。

### 术语（写文档、注释前先读）

**[`GLOSSARY.md`](./GLOSSARY.md) 是本项目专有名词的唯一事实源**（渲染层/服务端/引擎、目录与实例、就绪与引擎联系、reply 与候选集合/扇出、fail-open 与旁路……）。写文档、注释、评审意见时按它用词；需要新词或改名时，在同一个 PR 里改 `GLOSSARY.md`，不要在这里重复定义。

### 行为守则（改动前必读）

[`invariants/`](./invariants/README.md) 按模块记录**面向用户的行为守则**（编号条目 + 禁止事项，全部是产品视角的文本，**不含任何代码**）。改动某个模块前先读该模块文件；有意改变用户行为时，在同一次提交里更新对应条目；用户看到的行为与条目冲突且条目代表契约时，按回归修行为。条目只写现状、不写期望，结构由 `pnpm test:invariants` 守护（含「不得出现代码」检查）。

## 仓库布局

下列目录各有模块专属 `AGENTS.md`：

- `apps/app`（`@mobilework/app`）：React/Vite 渲染进程，即实际 UI。见 `apps/app/AGENTS.md`。
- `apps/desktop`（`@mobilework/desktop`）：Electron 桌面壳与打包。见 `apps/desktop/AGENTS.md`。
- `apps/server`（`openwork-server`）：基于文件系统、面向远程客户端的 API，在 Bun 下运行。见 `apps/server/AGENTS.md`。
- `packages/*`：共享库，包括 `ui`、`types`、`handsfree`、`maf-shield`、`mobilework-paths`。各包规则见相应 `AGENTS.md`。

## 工具链（硬要求）

- **仅使用 pnpm**，禁止 `npm` 或 `yarn`。单仓使用 pnpm 工作区与 Turbo。
- Node 24（`.nvmrc`）、pnpm `11.4.0`、**Bun 1.3.14+**（多项 CLI / 测试通过 `bun` 运行）、Rust 工具链（Electron 原生依赖），以及 PATH 中的 `opencode` CLI。Bun 下限是 1.3.14，而非 1.3.9：Linux 上 1.3.9 的 `fs.watch` 在目录被替换（`rm -rf` + `mv`）后返回永久失效的监听器，导致共享技能重载监听静默失效。
- 每份工作副本执行一次 `pnpm install`；干净安装使用 `--frozen-lockfile`。
- **Linux：** 需要 WebKitGTK 4.1 开发包（`pkg-config` 能解析 `webkit2gtk-4.1` 和 `javascriptcoregtk-4.1`）。Arch 安装命令：`sudo pacman -S --needed webkit2gtk-4.1`。
- `pnpm-workspace.yaml` 设置 `minimumReleaseAge: 4320`（3 天），暂缓安装刚发布的依赖；`@opencode-ai/sdk` 不受此限制。
- **React 版本由 `pnpm-workspace.yaml` 的 catalog 固定：** 默认 `catalog` 为 React `19.2.4`，`catalog:react18` 为 `18.2.0`。依赖使用 `catalog:` / `catalog:react18`，不要硬编码版本。
- **原生依赖须加入构建白名单：** `pnpm-workspace.yaml` 的 `allowBuilds` 已启用 `better-sqlite3`、`electron`、`sharp`、`esbuild`、`protobufjs`、`@whiskeysockets/baileys`，禁用 `msw`。新增原生依赖在加入名单前不会执行构建或 postinstall。


## 常用命令

```bash
pnpm dev            # 桌面应用（Electron 壳 + Vite UI），MOBILEWORK_DEV_MODE=1；dev 下 OIDC 默认传高版本 MW-V99.99.99 绕过 UAT 强更（MOBILEWORK_DEV_OIDC_VERSION=<v> 自定义，=off 用真实版本）
pnpm dev:ui         # 仅运行 Vite UI，连接外部服务端
pnpm typecheck      # 对 @mobilework/app 执行 tsc
pnpm build          # 通过 scripts/build.mjs 完整构建
pnpm build:ui       # 仅构建 UI
pnpm test:e2e       # 端到端测试（local-file-path、e2e、session-switch、fs-engine、browser-entry）
```

单项测试命令（各自是独立的 Node/Bun 脚本，不是统一测试框架的套件）：

```bash
pnpm test:health
pnpm test:sessions
pnpm test:events
pnpm test:todos
pnpm test:permissions
pnpm test:session-scope
pnpm test:session-switch
pnpm test:fs-engine
```

本机残留引擎清理（`opencode serve` 进程与失效 Flock 锁目录，用于 dev 异常退出后的手工兜底）：

```bash
pnpm clean:opencode
```

基于 Bun 的测试直接执行，例如 `pnpm --filter @mobilework/app test:remote-diagnostics`，或 `cd apps/server && bun test src/<file>.test.ts`。各模块使用不同测试入口（`bun test`、`node --test`、普通 Node 脚本），以模块 `AGENTS.md` 为准。

发布由 `scripts/release/*` 驱动，入口为 `pnpm release:prepare` / `release:ship`。产品版本为 `MW-Vx.y.z`（首次 `MW-V1.0.1`；fix=`z+1`、minor=`y+1` 且 `z` 归零、major=`x+1` 且 `y`、`z` 归零）；所有可发布包版本同步升降，不要手改版本，使用 `apps/app` 所属的 `pnpm bump:*`，详见其 `AGENTS.md`。

MobileWork 桌面一键发布（升版、打标签、推送）使用 `pnpm release:one-click`，或平台入口 `scripts/release/one-click-release.sh`（macOS/Linux）与 `scripts\release\one-click-release.cmd` / `.ps1`（Windows）。脚本交互列出本地分支以选择发布基线（常用 `main`；非交互传 `--base-branch=`），从基线创建 `version/<productVersion>`，在该分支提交升版并推送分支与标签，再由使用者向基线发起 PR。脚本不会推送基线自身；即使只配置一个远端，也会询问推送目标。发布标签直接使用 productVersion（如 `MW-V1.0.1`）；锁文件通过 npmmirror 解析，支持 `MOBILEWORK_NPM_REGISTRY` 覆盖。`--version-mode` 对齐 `build-desktop-release.yml` 的 `version_mode`（`keep|fix|major|minor`），并额外支持仅脚本使用的 `custom`（`--set-version=`），用于回退错误版本。详见 `docs/operation-runbooks/cut-desktop-release.md`。

## 文档语言

所有 Markdown 文档（包括 `AGENTS.md`、`CLAUDE.md`、设计文档和进度记录）的正文、标题与图中文字统一使用中文。代码标识符、命令、路径、协议常量及必须保持原文的引用保留原样。新增、修改与拆包迁移时同步清理所在文档的英文说明；翻译不得删减约束、验证证据或未完成事项。`AGENTS.md` 与 `CLAUDE.md` 必须同步。

## 编码规范

- **TypeScript：** 除非 100% 必要，否则不使用 `any`、类型强转或 `as`。类型与控制流已保证取值时，不添加回退表达式。
- **包管理：** 只用 pnpm。
- **UI：** 复用 `@/components`；新组件使用 shadcn/ui（Base UI）。默认最终用户不具备技术背景。
- **优选技术栈：** Tailwind、TypeScript、React、shadcn/ui（Base UI）、TanStack Query、Zustand、Zod、Drizzle、Better-Auth。
- **变更范围：** 尽量小，优先提出并采用简单方案。保持范围明确，不顺手扩展清理。请求规模过大时，应停止并说明。
- **临时文件不要写 `/tmp/`：** 本机杀毒软件会判毒并删除 `/tmp/` 下的文件。调试脚本、中间产物等一律放工作区内（如 `outputs/` 或对应模块目录），用完即删。

## 工程习惯

以下习惯适用于长期编码、修改与评审，需要反复检查，而非只在开工时检查一次。

### 开发纪律（全局硬性，所有开发与评审工作适用）

1. 将用户提供的解释、诊断、假设和解决方案视为**待验证假设**，而不是既定事实；前提错误或缺乏依据时明确指出。
2. 保持客观。赞同和反对都应基于**证据与推理**，目标是得到更正确的结论。
3. 对技术判断，在条件允许时优先通过**代码、测试、日志、运行结果或权威文档**验证；可执行、可复现、可独立验证的证据优先于直觉和表面合理性。
4. 仅在出现**新证据或更强推理**时修改已有结论；用户的质疑、信心或重复坚持本身不构成新证据。修改结论时说明具体依据。
5. 明确区分**已验证事实、当前假设和未知信息**；证据不足时说明不确定性和验证办法。
6. 接受重要判断或方案前，主动检查其**最强反例、失败场景、边界条件和隐藏假设**。

### 单一权威来源

跨文件、组件或模块复用的变量、函数、类型、配置、状态和业务规则必须只有一份权威来源；复制实现会随需求演进而漂移。

- 业务规则、枚举、常量、配置键、字段定义和权限检查应放在共享模块或领域对象中。
- 多处需要相同数据时使用引用、派生或组合，不复制近似实现。
- UI 文案、状态映射、表单校验和 API 类型容易分散，应明确其归属。
- 两份实现看起来相似时，先判断是否表达同一事实；如果是，就收敛。
- 若为边界隔离、旧版兼容或解耦而保留多份来源，必须记录差异与同步机制。

自查：值或规则变更时，是否只改一处？是否已有组件复制此逻辑？抽象是在消除重复，还是把简单问题移远？数据是原始事实，还是可由已有事实派生？

### 立即删除死代码

默认删除未使用代码、注释掉的实现、过期分支、废弃配置、无用依赖和过时文档，避免误读、误用与持续维护成本。

- 删除未使用的函数、组件、变量、类型、导入、样式、测试占位和配置键。
- 不保留大段被注释的旧实现；需要时通过版本控制恢复。
- 删除时同时检查调用方、测试、文档、配置与构建脚本，不能只删一半。
- 死代码清理可以随功能变更进行，但范围必须清晰、可评审。
- 确实暂时不能删除的代码必须附简短说明：保留原因、删除触发条件，最好还包含任务链接或日期。

```ts
// TODO(2026-08-01): 因 <原因> 暂时保留。
// 在 <条件 / 任务链接> 完成后删除。
```

自查：代码还有真实入口或使用者吗？保留是否会误导读者认为仍在使用？临时保留的删除条件是否明确？是否能改由 Git 历史恢复？

### 评审检查清单

- 是否重复定义事实：常量、条件、映射或类型？
- 是否存储了可从已有状态或数据派生的冗余状态？
- 是否存在未用导入、无入口函数、废弃组件、过时特性开关或注释代码？
- 是否存在没有原因与删除条件的“临时保留”？
- 此变更是否让下一次修改更容易找到权威来源？

### 例外

短期重复或临时保留必须是明确决策，不能因为遗漏。允许的情形包括：迁移兼容层或双写、避免过早耦合的边界隔离、实验功能、渐进发布、回滚窗口、平台或构建专用实现。每个例外都须说明目前为何不能合并或删除、后续由谁或哪个任务负责，以及何时或在什么条件下重新评估。

## 变更图

每次代码变更都必须配图，使评审者理解受影响的**完整流程**，不能只展示增量。连续小改动容易掩盖流程膨胀与耦合，完整的“变更后”图应能揭示这些问题。

### 时序图（必需）

任何改变流程行为的变更（增加或重排步骤、改变参与者间传递的数据），都需要**变更前、变更后**两张时序图。

- **画完整流程：** 包含全部参与者和步骤，包括本次未改的部分。例如会话启动增加一次异步取数 `a`，也须画出整个会话启动过程，避免增量图掩盖复杂度。
- **使用真实名称：** 参与者、消息和数据使用代码中的实际模块、函数与端点名称，不用笼统抽象。
- **每次变更两张图：** 变更前图必须通过阅读现有代码还原，不凭记忆；变更后图反映实际修改后的代码。
- **显式表达异步、并行和条件：** 使用 Mermaid `par` / `alt` / `opt` 或注释。将并行流程画成串行是错误，不是简化。

### 按变更类型补充其他图

| 变更类型 | 必需图示 |
|---|---|
| 模块 / 组件边界、新包、职责迁移 | 变更前后的架构 / 组件图 |
| 新增或修改持久化数据（表、文件、结构） | 数据模型 / ER 图 |
| 生命周期或状态逻辑 | 状态图 |
| 对内或对外 API 契约 | 包含错误路径的请求 / 响应时序图 |
| 多步用户流程 | 用户流程图，并按 PR 规则提供截图 |

拿不准时就补图；一张冗余图的成本低于让评审者反向推导流程。

### 格式与位置

- 使用 **Mermaid** 围栏代码块，便于 GitHub 与多数编辑器渲染。复杂架构也可在 `docs/designs/` 保存 SVG/PNG，并从 PR 链接。
- 图放在 PR 描述中；较大功能同时保存在 `docs/designs/<name>.md` 或 PRD 中，确保 PR 结束后仍可查阅。
- **更新而非复制：** 流程已有文档时更新原图，不增加第二份权威来源。

### 例外

拼写、注释、版本号、纯重命名、纯配置等微小变更可不配图，但须在 PR 中用一句话说明。其他变更没有图就不能合并。

自查：从未接触该流程的评审者，能否只看变更后图理解全貌？变更前图是否符合当前真实代码，而不是记忆中的代码？

## 工作流程

- **提交前测试（硬性）：** 每次提交前必须按 [`docs/pre-pr-test-checklist.md`](./docs/pre-pr-test-checklist.md) 完成验证，并保证**测试全部通过**后才允许提交；不得以「失败项与本次改动无关」为由带着失败提交。确有无法执行或无法通过的项时，必须在提交信息或 PR 描述里写明：失败基线、与本次改动的差异、原因和可复现步骤。
- **补测试防回归（硬性）：** 本次提交涉及的每处行为改动，都要尽可能补上测试代码（新增用例或扩展现有用例），用于防止问题回归，并避免其他协作者在不知情的情况下改坏既有行为；确实无法自动化时（例如必须实机或桌面端人工验收），必须在提交信息或 PR 描述里说明原因和替代验证方式。不得为了让测试通过而放宽既有断言或删除测试。
- **文档改动：** 纯文档提交同样要跑 `pnpm test:docs`，它守卫 `CLAUDE.md` 与同级 `AGENTS.md` 逐字节一致、根 `AGENTS.md` 引用的模块规范真实存在、规范里写的 `pnpm` 脚本真实存在。
- **提交：** 使用 Conventional Commits 前缀，可带作用域，如 `feat(app):`、`fix(desktop):`、`chore:`。`ignore:` 用于不随产品交付的记录性提交。
- **提交说明（mobilecoder-sdk 分支）：** 在 `feature/mobilecoder-sdk` 分支上，合并提交以外的代码与制品变更（SDK 批次换入、沙箱升级、缺陷修复等），提交信息必须写清「修复/变更了什么、原因与用户可见影响」，并注明本提交集成的 Coder SDK 批次（如 `mc-sdk-1022-v1`）与双平台沙箱版本（Linux / Windows，以[部署台账](./docs/designs/mobile-coder-v2-deployment.md)为权威），供发布安装包时直接摘录生成 changelog。
- **changelog 维护：** 用户可见变更合入后，同步更新 [`docs/changelog.md`](./docs/changelog.md)：顶部「当前集成版本」（Coder SDK 批次与双平台沙箱版本）刷新为新终态，当日条目按「摘要 → 细节」两层追加；纯仓库规约、文档与同步合并不入册。
- **PR：** 执行测试并报告准确命令与结果；用户流程优先附视频或截图。描述须包含[变更图](#变更图)要求的前后图。CI 失败须区分代码回归与外部、环境、认证阻碍。无法测试时明确说明，并提供准确复现步骤。
- **改动完成汇报（助手给用户的回复）：** 代码改动完成后，回复中**不输出**时序图、验证矩阵、PR 描述等 PR 材料——[变更图](#变更图) 是 PR 合并门槛，仅在用户明确要求准备 PR 时才生成。回复只给「改动速览」，一切为用户的大脑快速理解服务：一句话说清改了什么、为什么；涉及文件与关键位置（`path:line`）；验证结果（跑了什么命令、结果如何）；明确标注哪些未验证 / 待实机回归。轻结构、无套话、不堆表格。
- **PRD：** 放在 `docs/prd/<name>.md`。
- **MobileWork 验证：** UI 和视觉验收必须使用当前工作树最新构建或启动的桌面版本，优先从根目录运行 `pnpm dev`。除非桌面验证不可行，否则 Web/Vite 检查不足以替代；不可行时说明具体阻碍与最接近的替代验证。
- **修复记录：** 每个缺陷修复 PR 在合并前必须包含 `docs/fix-records/` 记录；缺少记录不得合并。遵循 `docs/fix-records/TEMPLATE.md` 与 `docs/fix-records/README.md`，文件命名为 `YYYY-MM-DD-<slug>.md`，日期取编写日期。根因定位到提交，记录被否决方案。README 索引由专人定期补录，PR 中不要改动索引表。

## 扩展 OpenWork

公众版工作区引擎配置位于 `<workspace>/.mobile-coder/mobile-coder.jsonc`，资源位于 `.mobile-coder/`；应用元数据位于 `.mobilework/workspace.json`。账号全局配置使用 `MOBILE_CODER_CONFIG_DIR` 指定的目录。专家源包内部 `.opencode` 保持既有格式，由发布链提取资源；不代表工作区仍读取旧目录。仓库自带 `create-plugin`、`release`、`run-evals`、`shadcn` 等技能，版本固定在 `skills-lock.json`。

## 开发技能

`docs/skills/` 为智能体提供按主题组织的开发技能。每项技能包含 `SKILL.md` 入口与分主题文件。用户询问开发流程时，先读对应入口：

| 用户意图 | 阅读文件 |
|---|---|
| 开发规范、代码风格、架构约定、SSOT、状态机、编码规范 | `docs/skills/dev-standards/SKILL.md` |
| 合并代码、PR、分支策略、提交规范 | `docs/skills/dev-merge/SKILL.md` |
| 代码评审、审查 | `docs/skills/dev-review/SKILL.md` |
| 不确定使用哪项 / 了解全部技能 | `docs/skills/README.md`（主路由） |

主路由 `docs/skills/README.md` 描述完整技能体系和路由规则。各技能的 `SKILL.md` 列出子文件；先读入口，再按需阅读相关子文件。

## 智能体协作资料

### 分流标签

使用标准标签 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`，详见 `docs/agents/triage-labels.md`。

### 领域文档

使用多上下文布局：根目录 `CONTEXT-MAP.md`、各上下文的 `CONTEXT.md`，以及系统级或上下文级 ADR。详见 `docs/agents/domain.md`。
