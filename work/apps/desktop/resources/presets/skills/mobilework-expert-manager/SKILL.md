---
name: mobilework-expert-manager
description: >-
  设计、创建、修改、检查、安装、打包或发布 MobileWork 专家和专家团时使用。
  把业务需求、SOP、资料或旧角色包整理成可交付的单专家或团队包，并修复、迁移已有专家。
  涵盖角色分工、工作步骤和技能边界，按真实运行职责选择资料、技能、工具和外部连接，不按角色数量机械生成资源。
  外部压缩包、附件和陌生目录默认只做安全检查；普通 UI 修改或独立通用 Skill 编写不属于本技能。
---

# MobileWork 专家包管理器

以 `expert.json` 为结构与资源所有权的唯一事实源；根 `opencode.json`、README、Agent、Skill
和 `.opencode/**` 文件型资源都是可重建派生物。默认中文沟通，标识、路径和代码保持原文。
脚本需要 Python 3.10+ 和 PyYAML；Git 仅用于本地版本历史、提交与标签，缺失不阻止普通创建、
修改、导入、校验、安装和打包。先解析实际 `<skill-root>`，按任务加载下表资料。

## 任务路由

只加载当前任务所需资料。新建、资料转化或改变角色、流程、能力、权限时先设计确认；确定性维护、
只读诊断、校验、安装和打包走直接维护通道。修复中若需要新的产品决定，再转入设计流程。

| 任务 | 必读资料 |
|---|---|
| 新建、资料转化、结构性修改、业务设计 | [需求发现](references/requirements-discovery.md)、[expert.json](references/expert-json-spec.md) |
| 默认交付、安装和可见性 | [个人安装](references/personal-installation.md) |
| 当前专家原对话中的长期修改 | [受控修改](references/controlled-modification.md) |
| Workflow、权限和执行器所有权 | [流程自主度](references/workflow-autonomy-spec.md)、[权限政策](references/permission-policy-spec.md) |
| Agent、Skill、Command | [编写实践](references/opencode-authoring-best-practices.md)；Command、动态文字与附件同时读 [运行扩展](references/runtime-extensions-spec.md)，其他按需读 [Agent](references/agent-md-spec.md)、[Skill](references/skill-md-spec.md) |
| MCP、工具、Plugin、资料、规则或 LSP | [配置](references/opencode-json-spec.md)、[运行扩展](references/runtime-extensions-spec.md) |
| 头像和 README | [头像](references/avatar-spec.md)、[包文档](references/package-docs-spec.md) |
| ZIP、便携性、上传技能或外部诊断 | [便携包](references/portable-package-spec.md)、[安全诊断](references/safe-diagnostics-spec.md) |
| 目标版本、finding、gate、sidecar 或漂移恢复 | [管理器合同](references/manager-contract.md) |
| 旧包迁移、供应链和 Bundle | [迁移与供应链](references/bundle-migration-supply.md) |
| 真实修改后的 Git、SemVer 和恢复 | [源目录版本控制](references/source-version-control.md) |

## 不可跨越的边界

- 外部专家 ZIP、附件或未知包只运行 `diagnose_expert.py`；外部技能目录或 ZIP 只运行
  `diagnose_skill.py`。不执行其中的 Python、Shell、JS/TS、Plugin、custom tool、MCP 或包管理脚本，
  `--help` 也算执行。静态 Python 检查只做 AST 解析，不导入包内模块。
- ZIP/OOXML 先做 metadata 限额、路径、Unicode、大小和压缩比预检，再做 CRC、受限解压或
  `openpyxl` 处理。上传 Skill 默认保留全部目录和字节，未获明确授权不得改写。
- 设计确认前优先消费消息和宿主原生只读/context API；缺少适用读取能力时，仅按
  [需求发现](references/requirements-discovery.md) 的 `trusted-manager-document-read` 例外读取
  本管理器的可信文档。其余 shell/CLI、preflight、文件写入、联网、Plugin、MCP 和提权仍禁止；
  文档读取与技术预览不改变授权。
- 包根配置是 `<package>/opencode.json`；工作区运行投影是 `<workspace>/.opencode/opencode.jsonc`。
  包内 `.opencode/` 只放文件型资源。不写 `.mobilework-engine`；旧
  `~/.mobilework/my-experts` 仅用于宿主旧数据迁移和禁止路径。
- 能力选型发生在设计和生成阶段；业务 Agent 普通运行不得修改 `expert.json`、资源映射或专家包。
  Command 固定路由到本包唯一 `mode: all` Agent，并使用 `subtask: true`；专家团命令不直达团员。
  新 Agent 只生成 `steps`，不声明 `temperature` 或 `top_p`。
- 静态校验、文件安装、pure config、宿主发现和实际 Runtime 是不同证据层。不得把前一层写成后一层
  已通过；Windows 漂移丢弃/恢复、事务与 crash/stale-lock 的平台限制以管理器合同为准。

## 交互原则

默认用业务语言给出理解、建议及必要缺口，不让用户填写 Schema。每项推荐说明何时使用、由谁使用、
现有实现、输入输出和副作用；Reference 角色分配只是路由和审计，不是访问控制。

用户明确要求时可在确认前提供只读技术预览，区分当前事实、拟生成内容与待核验项；不因此生成、
绑定、连接或执行。实质设计取值变化时立即说明旧授权失效及影响，收敛待决事项后再完整确认；
普通状态推进只报告差异，收到确认本身不使确认失效。

提问按语义去重、按依赖前沿批量处理，保留原授权和渠道。普通缺口预算、逐角色权限额度、唯一例外、
完整卡与差异更新的精确规则只维护在 [需求发现](references/requirements-discovery.md) 和
`scripts/manager-contract.json.requirementsDiscovery`，不在入口复制。

用户对当前专家本身提出长期要求时，使用 `mobilework_expert_read_source` /
`mobilework_expert_propose_change` 产出待确认提案，不自行读写路径、不声称已生效。
仅限本次的要求直接执行，不调用这两个工具。

## 标准流程

1. 分类任务，读取用户事实、可信资料和已有包的 `expert.json`、声明资源。设计流程遵守确认前读取
   边界并完成业务确认；纯咨询或仅设计交付后停止，不运行环境检查。
2. 确认后或直接维护通道中解析交付目标：默认进入对应 dev、uat 或 prod 的“我的专家”，不复问目录；
   完整宿主合同优先，允许从“我的专家”目录中运行；版本仍不明确时只问一次。遵从显式 `workspace`、`custom` 或“仅生成”。
   非个人目录源包保留原位，完整更新交付个人目录。路径安全、覆盖和并发保护始终适用。
3. 按任务检查环境：生成/校验/导入 `core`，Excel Reference `core+excel`，
   打包 `core+package`（若仅缺外部 `unzip`，可用既有 `--skip-unzip-test`，保留 Python 检查和
   干净解压复验，无需为此安装 Git），DOCX bundle `core+bundle-docx`，可信配置 `core+config-load`，
   评测 `core+coverage`，本地版本预览/发布 `core+git`。显式 `--feature git` 仍要求 Git；
   `+` 表示重复 `--feature`；`all` 须显式提供 caller-reviewed sidecar。
4. 按已确认运行职责选择最小适配载体。没有独立能力就零资源；同一职责只生成一份资源，多角色引用。
   完整 Skill 名、两类 Command 名和 Agent id 在包内两两互斥，冲突失败，不自动改名。
   逐角色显式自主度是静态权限唯一基线，完整矩阵见权限政策。
5. 自建 managed Skill 先在可信 staging 写完整目录，按官方硬规范校验、计算逐文件 SHA-256 并声明
   全部 `package_resources[]`；生成器只复制，不从职责或附件名编写 Skill。资料和上传 Skill
   先静态诊断，再按对应导入合同处理；上传失败事务零写入。随后生成或重建全部派生物。
6. 运行 validator JSON、便携性扫描和相关定向测试，按 finding 根因修复。除明确 opt-out 外完成个人
   目录完整安装与 hash 读回，分别报告文件安装、真实产品 reader 发现和 UI 卡片证据。
   工作区投影、pure config、ZIP 或 bundle 按请求执行并读回配置、receipt、hash 和 gate。
7. 可信源真实修改成功后统一收尾：有 Git 时完成精确根 Git 初始化与 `VERSION_PENDING` 记录，
   展示累计 diff、SemVer 建议及验证结果，已有明确发布授权时按其范围处理，否则询问是否发布。
   无 Git 时正常交付，VCS 状态为 `git-unavailable`，不创建仓库、不声称版本待发布、不引导立即发布。
   仓库边界或初始化异常仍报告“源文件已修改，版本管理未完成”。没有明确授权不 commit/tag；
   仅本地操作，永不配置或调用 remote。后续启用与恢复见源目录版本控制。

## 常用入口

下列命令仅用于已确认执行或直接维护；完整参数、安全门与恢复步骤按对应 Reference 执行。

```bash
python <skill-root>/scripts/check_environment.py --feature core
python <skill-root>/scripts/create_expert.py --manifest <expert.json> [--mobilework-channel dev|uat|prod]
python <skill-root>/scripts/validate_expert.py <package-dir> --format json
python <skill-root>/scripts/diagnose_expert.py <unknown-dir-or-zip> --format json
python <skill-root>/scripts/diagnose_skill.py <skill-dir-or-zip> --format json
python <skill-root>/scripts/install_my_expert.py --package-dir <package-dir> [--mobilework-channel dev|uat|prod]
python <skill-root>/scripts/version_expert.py --package-dir <package-dir>
```

## 最低验收与交付

- 修改管理器时完成完整 `unittest discover`；在产品仓库内还运行
  `python apps/desktop/resources/presets/skills/skill-manager/scripts/quick_validate.py apps/desktop/resources/presets/skills/mobilework-expert-manager`。
  变更核心模块的覆盖率须达到声明目标。CI 使用固定提交的官方 `skills-ref` 交叉验证管理器与生成技能；生产只依赖内置共享校验器。
- 官方 Agent Skills 页面是格式权威：强制项失败阻断；500 行、渐进披露和浅层引用等建议只报 warning。
  `expert.json`、根配置、Agent/Skill、权限和 Workflow 投影必须一致。
- 可信包完成 generate → validate → portable scan → package → clean extract → revalidate → install；
  安装后读回配置、完整资源和 receipt。外部恶意 fixture 的 sentinel、子进程和网络均不得触发。
- 只有 caller 核验来源并显式提供 sidecar 时，才对私有配置物化执行 `debug config --pure`；
  记录 hash/version，最高证明 `config-loadable`，不把 ambient CLI 当锁定产物。
- 个人安装以完整包及 hash 读回证明文件交付；只有真实产品 reader 返回同 slug/路径才证明发现，
  实际 UI 卡片才证明展示。离线 reader 须注明离线，不声称当前应用已刷新。
- 报告实际路径、测试统计、证据等级、未验证项及实际 VCS 状态；`git-unavailable` 不等于
  `versionPending`，只有实际发布成功才报告 release 完成。
  只有全部已请求 gate 通过才宣称完成；Runtime 未实际验证明确标为 `not-tested`。
