# packages/mobilework-paths — `@openwork/mobilework-paths`

MobileWork 文件系统路径和工作区配置解析的唯一事实来源，遵循根目录 `AGENTS.md`。

- 手写普通 ESM `.mjs` 及配套 `.d.ts` —— **没有构建步骤**；修改 `.mjs` 时必须同步修改 `.d.ts`。唯一依赖为 `jsonc-parser`。
- 导出包括 `.`（`index.mjs`）、`./constants`、`./config`、`./engine-trace-registry`（引擎 run trace registry 的解析/匹配与 W3C traceparent 校验；零 import，桌面主进程读侧与引擎插件读侧共用同一实现）、`./directory-identity`（目录身份 SSOT：规范形/身份键/包含/最长归属；纯逻辑、零 import，渲染层与插件 bundle 都可引用）、`./opencode-env`（保留环境代理配置的同时，强制 OpenCode 的 IPv4 环回调用绕过代理直连）、`./opencode-registry`（幂等设置 `.npmrc` 镜像）、`./opencode-seed`（为工作区原生引擎目录和账号配置目录预置插件运行依赖；仅预置当前引擎使用的完整 zod，不携带旧插件 SDK 或 npm 锁文件，当前引擎自行准备原生插件接口；`.npmrc` 委托给 `./opencode-registry`）。
- 工作区应用元数据为 `<root>/.mobilework/workspace.json`；引擎配置和资源位于 `<root>/.mobile-coder/`。默认配置名为 `mobile-coder.jsonc`；已有 `mobile-coder.json` 时按引擎优先级读写该文件。目录和文件名通过本包共享常量与函数派生。
- **全新安装约定：** 不回读、迁移或删除工作区旧 `.opencode` / `mobilework.*` 配置。工作区根的 `mobile-coder.json{,c}` 可由引擎合并，但不属于宿主可写目标。专家源包仍保留 `.opencode` 格式，经既有发布链进入账号配置目录；不修改包格式。新安装的 `.mobile-coder/mobile-coder.jsonc` 默认写入引擎记忆子系统关闭项（`memory.session_memory=false`、`memory.auto_extract=false`）；存量工作区不迁移或改写磁盘配置，由托管引擎的 inline 运行时配置注入同一份关闭项（inline 优先于工作区文件），老工作区下一次引擎启动即生效。
- **目录发现边界：** 宿主引擎启动适配层使用工作区标记或 Git 根限定配置发现；无 Git 工作区的子会话也读取本工作区资源，不向外部祖先或用户主目录扩散。该适配层独立随引擎分发，目录与标记常量通过契约测试和本包保持一致。
- **技能入口：** `./skill-entry` 统一查找实际文件名并将入口规范为 `SKILL.md`；安装暂存区和存量启用发布共用，大小写冲突必须拒绝，禁止依赖大小写不敏感文件系统的存在性判断。`./skill-policy` 维护已保存与已发布快照，运行时按请求读取已发布状态。
- **技能覆盖层：** `mobileworkSkillsDir()` 是安装池，同级 `mobileworkSkillsEnabledDir()`（`skills-enabled`）才是 OpenCode 全局发现读取的目录。禁用操作按账户启用快照同步该覆盖层，禁止直接让引擎发现安装池。`inspectMobileworkEnabledSkillsOverlay` 从磁盘派生占用项与可用项（正确链接到当前安装包且入口已规范化），发布状态与幂等判定共用；禁止仅凭链接名称判断已生效。被真实目录/文件占用（非符号链接）的槽位不再拒改：`syncMobileworkEnabledSkillsOverlay` 会把它移到 overlay 同级 `skills-quarantine/<UTC时间戳>/<原文件名>` 后收敛（失败才记 diagnostic 并保持 ok:false）；隔离目录不属于引擎发现范围。已从产品删除的托管技能只登记在浏览器安全的 `constants.mjs` 的 `RETIRED_MOBILEWORK_SKILL_IDS` 墓碑清单中（`index.mjs` 重导出）：桌面启动时删除安装池旧副本，渲染层对账删除账号注册表旧条目，overlay 同步始终排除这些技能；运行时保留权限与工具调用硬拒绝，但不把它们写入启用/禁用技能提示词。
- **账号级会话存储：** `MOBILEWORK_CONTEXT_PROMPTS_DIR` / `MOBILEWORK_TOOL_RESULTS_DIR` 与 `mobileworkContextPromptsDir()` / `mobileworkToolResultsDir()` 是引擎内插件会话存储（技能提醒锚点 `context-prompts`、工具结果索引 `tool-results-v1`）的唯一落点：账号态落在 `<账号根>/…`（随换号/登出由 `applyAccountScopedPathEnv` 删改），env 缺席（standalone server）回落 `<mobileworkRoot>/…` 共享根。插件不得自行拼 `mobileworkRoot()`——共享根在登录态下位于沙箱申报范围之外，逐条审批即由此而来（HITL-55）。

```bash
pnpm test    # 覆盖路径、依赖边界、OTEL、镜像和预装测试
```

`dependency-boundary.test.mjs` 约束哪些包可以依赖本包；修改导出后必须运行测试。
