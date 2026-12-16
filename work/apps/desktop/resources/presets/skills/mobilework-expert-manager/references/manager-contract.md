# 管理器版本、诊断与证据合同

## 目录

1. [版本输入](#版本输入)
2. [不可信输入](#不可信输入)
3. [安装 receipt 与漂移门](#安装-receipt-与漂移门)
4. [配置边界](#配置边界)
5. [结构化 findings](#结构化-findings)
6. [Gate 与证据等级](#gate-与证据等级)
7. [可信 sidecar](#可信-sidecar)
8. [需求发现合同](#需求发现合同)
9. [退出码](#退出码)

## 版本输入

目标 OpenCode 版本按 `--target-engine-version`、
`MOBILEWORK_TARGET_ENGINE_VERSION`、`--host-contract`、`unknown` 的顺序解析。
版本字符串只证明来源和冲突，不自动证明能力。host contract 的 `capabilities` 仅在其版本与
生效目标版本一致时可作为显式能力证据。机器可读政策源是
`scripts/manager-contract.json`；Python CLI 常量从该文件加载，测试对读回值和实现支持边界做一致性
校验，不在 reference 中复制当前合同版本。唯一例外是 `cli_contract` 的最小 emergency renderer
schema：仅在机器合同损坏时输出一个 exit 3 文档，action 在该 fallback 下绝不执行。旧专家包仍可
诊断、校验和安装；缺少角色 Reference
绑定时给兼容 warning。结构性修改前先生成迁移预览，让用户确认每项 Reference 的使用角色，以及
既有 workspace Instruction 是否仍应全局生效。不得静默把全局规则改成角色规则。

Reference 能力只看已核实的 host contract：

- `references=true` 时使用原生 local/Git 投影；
- 能力不支持或未知时，local Reference 在安装阶段降级为角色专属派生 Skill；
- 能力不支持或未知时，Git Reference 在写 workspace 前返回 `capability-missing`。

不能根据 OpenCode 版本号猜测 Reference 能力。Git 异步 materialize 成功属于独立 Runtime 证据。

## 不可信输入

文件系统输入在读取内容或计算 provenance 之前，必须按
`scripts/manager-contract.json.inputLimits` 完成元数据预检。内存快照限制为总计 64 MiB、单文件
16 MiB；归档解压限额是另一套流式风险门，不能反向扩大内存快照限额。`safe_input.inspect()` 拒绝
symlink、Windows reparse point、FIFO、socket、字符/块设备和未知对象，并限制原始目录条目数、
总大小、单文件大小、路径长度及路径深度。原始条目门在排序、完整物化和 exclusion 判断前生效，
被排除的同级条目也计数；探测到第 `maxEntries + 1` 个条目即停止，不再消费后续 iterator。

包快照 exclusion 的机器可读真源是 `packageSnapshotExclusions`。通用 `inspect()` 保留所有条目；
显式 `inspect_package()` 只跳过包根 `.git` 子树，并记录已经 `lstat`/类型检查的根 `.git` 路径和
identity metadata。根 `.git` 本身若为 symlink 或 Windows reparse point 仍必须拒绝，但其内部
对象不枚举、不物化。根 `.git` 的内容变化不得改变 package tree hash；嵌套 `.git` 不视作包根
源码元数据，仍进入快照并接受类型和资源门。

`.cache`、`__pycache__`、`.DS_Store`、`.pyc`、`.pyo` 不属于 package exclusion，必须保留给
validator/diagnose 产出不可分发 finding。`package_snapshot`、validator、diagnose、packager 和
installer 必须消费同一个 `inspect_package()` 结果，不能为了过滤 finding 再扫描原始 package。

通过预检的文件使用 `O_BINARY | O_NOFOLLOW | O_NONBLOCK`（平台支持时）打开，并在打开前、
打开后、读取后及最终复核 identity、大小和时间戳。任何竞态统一返回
`INPUT_CHANGED_DURING_SCAN`。受保护读取的内容、逐文件 hash 和 tree hash 固化到同一个
`InputSnapshot`；消费者不得重新无保护遍历原路径。当前实现把快照内容保留在内存中，因此除
Python 对象开销外，持久 payload 受 64 MiB 总量门约束，单文件 `chunks` 合并产生的瞬时副本受
16 MiB 单文件门约束。

当前 Candidate 已在 validator、`diagnose_expert.py`、`diagnose_skill.py`、package 与 install
入口对预检失败立即阻断。既有 validator reader 只重开快照 materialize 的可信临时目录，不重开
原输入；importer 等剩余入口仍待迁移，因此不得宣称所有入口完成单快照消费。真实 Windows
reparse point 也保持 `not-tested`。

## 安装 receipt 与漂移门

新安装及成功升级写 contract 3。contract 3 在 contract 2 的精确文件、mapping、scalar、list 和
dependency ownership 之上，增加 `packageTreeSha256`、`manifestSha256`、
`managerContractSha256`、`targetEngineVersion`、`targetCapabilitiesSha256` 和
`projectionSha256`。这些字段分别从同一 `InputSnapshot`、机器合同、安装时 resolved target
（允许 `unknown`）和包拥有的投影复算；`projectionSha256` 不覆盖无关 workspace 配置。只有
receipt 中 exact target 与 trusted-config 的显式 target 复算一致时，证据链才可继续。

contract 1/2 继续支持保守卸载和无漂移升级；contract 1 的 list/dependency ownership 不可信，
所以相关值只保留、不删除。旧 receipt 不能获得 `config-loadable`，但干净升级成功后会重写为
contract 3。

`managerContractSha256` 绑定整个 `manager-contract.json` 的原始字节。新增需求发现政策也会保守地
轮换该 hash：用旧政策写出的 contract 3 receipt 在安装包更新后不能继续获得
`config-loadable`，必须完成无漂移升级并读回新 receipt。不得排除新字段或改变 hash domain 来
静默延长旧证据。

同 slug `--force` 升级和卸载都在创建 staging 或修改 workspace 前执行
`verify_owned_state(runtime, receipt, all_receipts)`。检查范围包括所有 owned files、mapping、scalar
LSP，以及 contract 2/3 的 list 和 dependency；共享 owned file 也必须保持 receipt hash。合并读取
的完整 config、package.json、receipt tree 与待写目标状态从受保护 capture 解析；提交前同时重做
ownership 检查并比较 capture fingerprint，避免用旧 staging 覆盖并发用户新增项或 receipt。无关
用户新增项不算 owned drift，但若发生在合并之后，会以 `INSTALL_INPUT_STATE_CHANGED`、exit 1
停止并原样保留。config、package、receipt 与去重 target 共用同一 entry/byte budget；target 的 mode
和平台 file attributes 进入 state-bound content hash，ctime 进入同次 capture 的 identity fingerprint。
发现初始 owned drift 时返回
`INSTALL_OWNED_STATE_DRIFT`、不含原值的确定性 preview 与 `previewSha256`，exit 1，并保证
workspace、配置、依赖和 receipt 字节不变。当前 `previewSha256` 使用确认 domain v2，同时绑定
slug、规范化 receipt、完整 config/package.json/receipt set、所有受影响目标的 content-state hash
与 redacted drift。preview 项没有变化但无关用户配置或 receipt 字节变化时，确认 hash 也必须变化。

`--force` 本身仍永不丢弃漂移。高危升级必须同时提供：

```text
--force --discard-drift
--expected-drift-sha256 <force-only 输出的 previewSha256>
--confirm-discard-drift <exact-slug>
```

缺少任一参数或用于 fresh/clean install 时停止。初检后可以 staging，但在目标写入前必须在同一
workspace mutation lock 内重新 capture、复算 state-bound preview、比较 identity fingerprint，
再把 `staged ∪ stale` 的写前状态持久化到
`.opencode/.expert-drift-backups/<slug>/<UTC backup-id>/`。目录固定 0700，manifest 与编号 payload
固定 0600；manifest 保存 slug/id/time、确认与 post-state/receipt-set guards、路径、presence、mode、
size 与 hash，但 entry 不含配置原值。原本不存在的目标也以 absent entry 记录。manifest 最后写入并
fsync；临时目录通过 Darwin `renameatx_np(RENAME_EXCL)` 或
Linux `renameat2(RENAME_NOREPLACE)` 由已打开的 parent dirfd 独占 publish，不支持时 fail closed。
宿主缺少该原语时在写入前以 exit 4 阻止。backup filesystem 在 publish 时拒绝固定 no-replace flag
且 private cleanup 已验证时，以 exit 4 报告 `attempted: true`、`committed: false` 和
`rollbackVerified: true`；若 exclusive cleanup 也无法完成，则以 exit 3
`backup-recovery-required` 保留脱敏 private recovery path。quarantine rename 成功后 recovery path
切换到实际 quarantine；若目录已删除但 parent fsync 失败，则报告 parent 与
`durabilityUnverified: true`。目标文件 transaction 遇到相同拒绝时，
只在 rollback 已验证后以 attempted exit 4 返回，不得误报为 preflight 零执行。
publish 后复核 inode，失败读回只 quarantine/清理同一 identity，随后用 `safe_input` 完整读回，
才可进入 `commit_transaction`。POSIX 写入通过 `secure_transaction` 从已打开的 runtime/staging dirfd
执行 no-follow parent traversal、metadata/content hash 重绑定与 shared atomic no-replace rename；
guard 后出现的 symlink、特殊文件或同 inode 等长改写都会停止，不得按绝对路径跟随到 runtime 外。
所有 POSIX install、
uninstall 与 restore 在提交前还会复核 lock owner/workspace identity；成功后 contract 3 receipt、
完整目标状态、receipt set 与 backup post-state guard 必须读回一致。

独立恢复 operation 为：

```text
--restore-drift-backup <backup-id>
--expected-backup-sha256 <exact-backup-sha256>
--confirm-restore-drift <exact-slug>
```

backup id 不是任意路径，只能按机器合同从固定根推导。恢复前严格验证 backup tree/hash/slug，要求
当前同 slug contract 3 receipt 仍 clean，并要求所有受影响目标和完整 receipt set 等于安装后的
post-state guard；任一变化都以 `INSTALL_RESTORE_TARGET_CHANGED`、exit 1、零写入停止。恢复从受保护
payload 复制到私有 staging，再通过同一 transaction 和写前 guard 提交；读回必须等于原文件
bytes/mode pre-image
及原 state-bound preview。成功状态是 `drift-restored`、`evidenceLevel: valid`、`configLoad: blocked`：
`install` gate 同样为 `blocked`。它表示用户原始漂移已恢复，不表示该状态仍 installable，也不恢复
空父目录、时间戳、owner、ACL 或 xattr。

Python 写入口使用 lock protocol v2 的 `ownerToken/pid/createdAt/heartbeatAt/protocolVersion` 文档。
POSIX cooperative backend 使用 O_EXCL 获取，并在释放时把活动名原子移到 owner-specific quarantine，
复核 identity/token 后删除。Windows backend 逐级持有 reparse-free directory handle，以
`CreateFileW(CREATE_NEW)` 排他创建常规文件，使用 volume serial + 128-bit file id 绑定 owner；释放时
由同一 source handle no-replace rename 到 owner-specific quarantine，再标记 delete-on-close。不匹配
对象不会删除，两端都在 install/uninstall 最终提交前复核 lock owner/workspace identity。

heartbeat 和 stale reclaim 尚未验证，本轮不回收 crash 留下的 stale lock。高危备份与恢复只在
POSIX candidate backend 开放；Windows 高危丢弃与恢复在写入前以 exit 4 阻止。Windows 普通
install/uninstall 已持有 protocol-v2 lock，但目标文件仍沿用 legacy transaction，并在成功结果中报告
`transactionBackend: windows-legacy`、`workspaceLockProtocol: 2` 和 `transactionSecurity: partial`。
Windows reparse-safe 目标事务、stale-lock quarantine 与五阶段 crash injection 仍为 `not-tested`，
不能因锁或 focused 测试通过就宣称完整平台验证。

force-only human 输出必须包含 `slug` 与 `previewSha256`；高危成功 human 输出必须包含
`backupId` 与 `backupSha256`，从而无需改用 JSON 就能完成显式确认和恢复。提交后 readback 失败或
成功 action 的 lock release 未验证时返回 exit 3、`execution.attempted: true` 和
`committed-unverified`/`lock-release-unverified`，并在已发布 backup 的场景保留其结构化 id/hash；
rollback/cleanup 未验证时同样保留 `committed`、`rollbackVerified`、脱敏 recovery paths 和已发布
backup id/hash；被报告为恢复路径的 private staging 不会被自动清理。不得把已提交或可能已提交的
状态误报为 preflight 零执行。

## 配置边界

专家包配置始终位于 `<package>/opencode.json`；包内 `.opencode/**` 只保存文件型运行资源。
工作区安装器 `install_expert.py` 读取根配置并按所有权合并到 `<workspace>/.opencode/opencode.jsonc`，receipt 位于
`<workspace>/.opencode/.expert-installs/<slug>.json`。旧 `.mobilework-engine` 只允许出现在
迁移检测、禁止路径或历史说明中。

## 结构化 findings

schema v2 的 finding 原生提供 `code`、`severity`、`phase`、`path`、`location`、
`rootCause`、`remediation` 和脱敏 `evidence`。尚未迁移的旧校验点才允许 catalog 分类；
已知 fixture 不得退化为无意义的通用错误码。`--schema-version 1` 只适配同一结果，不重新运行。

## Gate 与证据等级

Gate 固定为 `archive`、`contract`、`portability`、`install`、`configLoad`，取值只有
`passed`、`failed`、`blocked`、`not-run`。`evidenceLevel` 只有 `invalid`、`valid`、
`installable`、`config-loadable`。Runtime 状态独立为 `not-tested`、`blocked`、`verified`。
静态校验、安装或 pure config 不能描述成真实 Runtime 会话已加载。

历史 `ValidationResult` provenance 记录 skill 路径与过滤后 hash、合同和 finding catalog 版本、
Python、目标 OpenCode 来源、输入 hash、安全阈值及 UTC 时间。已迁移的 install/trusted-config
envelope 改为记录该操作实际验证的 target、package snapshot、contract-3 receipt、projection、
owned state，以及 pure config 的显式 sidecar 路径、观测 hash/version；尚未迁移字段不得伪造为
已验证。任何入口都不得记录 secret 或完整凭据。

## 可信 sidecar

只对与当前 manager contract 3、supplied package、resolved target 和 captured runtime 一致的受控
安装使用
`verify_trusted_config.py --package-dir <package> --workspace <workspace> --sidecar <explicit-path>`，
并显式提供 `--target-engine-version` 或 `--host-contract`。脚本先验证安全包快照、contract 3
receipt、owned state、六项证据和 workspace 投影。config、package.json、receipt 与 owned files
先由同一受保护 capture 绑定 state hash，再以权限受限文件物化到私有临时 runtime，并在那里
重新验证 receipt、ownership 与 projection；任一门失败都不得启动 sidecar。通过后才隔离
`HOME`、XDG 与 ambient `OPENCODE_*`，执行 `--version` 和读取该私有 runtime 的
`debug config --pure`。显式 sidecar 通过 `O_NOFOLLOW` 打开；同一 descriptor 的字节在计算 hash
时复制到 0700 私有可执行文件，实际 `--version` 与 `debug config --pure` 只执行该副本，因此记录
的 `sidecarSha256` 绑定实际执行字节。resolved config 必须包含全部 projected values，最后再复核
原 workspace state hash 与 owned state。脚本不启动服务、不运行会话。不得自动搜索 sidecar，也
不得把 ambient 系统 CLI 冒充 caller 明确核验的锁定产物。目标版本冲突时停止。手写配置和
contract 1/2 receipt 不能
提升为 `config-loadable`。`--sidecar` 的可信来源由 caller 明确保证；Candidate 记录实际内容 hash，
但隔离测试本身不证明发布者真实性。

## 需求发现合同

`scripts/manager-contract.json.requirementsDiscovery` schema 18 是交互字段、状态、依赖、预算、
确认与展示规则的机器可读真源；业务解释与范例在 [需求发现](requirements-discovery.md)。
本次交互子合同调整保持根合同、专家 manifest、receipt、CLI 输出和宿主 API 的结构不变。
解析器严格校验子版本及字段，JSON、validator、合同测试、Reference 与 Eval 必须配套更新，
不能混用新 JSON 和旧解析器。策略仍处于 `managerContractSha256` 的 hash domain。

创建目标的宿主 payload、固定用户文案、label 映射、fallback 与零副作用集合仍由
`creationTargetSelection` 维护。角色显式自主度、最终设计授权、覆盖与执行安全门均不因交互精简移除。
统一宿主 adapter 尚属后续工作：由 `apps/desktop/electron/mobilework` 的 Skill Runtime/host-adapter
维护者实现 JSON 合同消费与唯一提问入口，届时再删除必要的 enforcement mirror；本地文档不能宣称
宿主已强制执行会话内 ledger。

### 字段分工

| 合同区域 | 唯一职责 |
|---|---|
| ledger 字段、状态、来源和渠道 | 会话内决定身份与处理历史，不写入包或安装投影 |
| `decisionIdentity`、`decisionIntroduction` | 语义去重、决定准入和真实外发边界 |
| `dependencySemantics`、`stateTransitionSemantics` | 选择收敛、拒绝/延期语义及授权来源 |
| `technicalMappingReturn` | 实质设计变化、状态重算、差异展示与完整卡重确认 |
| `authorizationSemantics` | 设计取值与状态推进的区别、授权保留及失效条件 |
| `presentationBoundary`、`capabilityDisclosure` | 默认业务表达、按需只读技术预览与能力影响披露 |
| `preConfirmationReadPolicy` | 可信管理器自身文档的受限读取来源、范围、路径和副作用边界 |
| `limits`、`extension`、`roleAutonomySelection` | 普通预算、逐角色权限额度与唯一例外 |
| `materialDecisionExecutionGate` | 当前设计授权、未决和阻塞执行门，与提问前沿解耦 |
| `questionChannelEvidence` | 独立宿主事件的证据要求，不能由 Agent 自述替代 |
| `environmentTaskFeatures` | 确认后执行与直接维护所需 feature；纯咨询/设计为空 |

### 设计与授权

`technicalMappingReturn` 比较行为、权限、成本和运行前提的实际取值，而不是把每次 status 更新都
视为设计变化。实质变化立即记录原决定、使旧设计授权失效、说明差异与影响，再重算依赖和处理缺口；
待决未收敛时不要求反复输出八区段卡，收敛后才完整展示当前设计并取得新确认。

普通回答、候选确认、等待、阻塞/恢复、来源补充或只读预览保持原授权，只展示变化与下一步；
若新证据同时改变设计取值，则进入实质变化分支。最终确认把 answered/proposed 提升为 confirmed，
确认本身不再次使授权失效。各业务决定、确定性投影字段及其 provenance 仍需可追溯。

八区段业务卡与信息来源附录保持完整，能力影响不得藏入开发细节。尚有 open/asked 时先处理 ready
前沿或等待；没有待决但仍有 blocked 时只能 design-only 确认，不能授权生成。恢复后重新检查原
授权与全部执行门：仅设计确认不会自动升级；已有生成授权且设计未变时，不因状态恢复重复确认。
未知依赖、环或任何 active material decision 的 open/asked/blocked 状态仍阻止生成与执行。

用户明确要求时，`presentationBoundary.technicalPreview` 允许确认前只读技术预览：标明当前事实、拟生成内容和
待核验项，脱敏秘密值。自身文档补证遵循 `preConfirmationReadPolicy`：优先原生只读/context API；
没有适用能力时，唯一进程例外 `trusted-manager-document-read` 只允许无 profile shell/只读 CLI，
使用宿主/调用方构造的读取指令校验路径、读取或搜索文本、计算文件哈希。文件限于已解析可信
`<skill-root>` 内的入口、机器合同和按任务路由的 Reference Markdown，不穿越符号链接或目录联接。
附件、外来包、其他目录、密钥、写入、持久缓存、联网、包脚本/preflight、Plugin/MCP 均不在例外内；
详细操作边界见 [需求发现](requirements-discovery.md#确认前的可信文档读取)。

展示字段、路径或实现渠道以及受限文档读取均不代表配置已生效，也不提升授权状态。实际外部绑定仍
要求可信入口证据、当前设计确认和执行权限；入口缺失时标为尚待交付并阻断绑定。
无 Runtime 证据时不声称连接可用。

### 提问、预算与收敛

决定按语义保持 id；首次 open → asked 才计费并写定渠道，已问未答只携带等待状态，不改写后重问。
普通缺口额度、每个用户已接受唯一角色的自主度额度和一次安全/权限/连接例外分别记账；每轮最多
三个独立首次问题，取消固定总轮数，不因重绘卡、改类型、改名或恢复状态重置历史消耗。
`limits.budgetBasis` 为 unique-semantic-decisions；expert/team.decisions 保存普通额度，
`limits.roleAutonomy.decisionsPerAcceptedRole` 保存逐角色额度；`extension.occurrences` 与
`extension.decisions` 分别限制例外次数与额外决定数。精确值由 JSON 维护，业务例子见需求发现文档。

依赖只表达用户显式延期或有证据支持的选择收敛，不因共享执行权限门连边。先对完整 ledger 校验并
计算 blocker closure，再求 open 且全部传递前提 resolved 的问题前沿；无关 asked 不抑制 ready 根。
blocked_by 聚合全部可达根，根包含自身，只有用户事实或可信证据能解除；多根须全部解除才恢复。
resume_status、source、授权、渠道和预算均保留，重算稳定且幂等。

最终拒绝不得由新候选重开；条件性延期须来自用户明确未来条件。角色或能力候选只能在其来源与
解决责任允许的范围提出，不能借恢复更换谁来决定。制度来源与可执行规则值分别记录：来源名称/版本
不能推出阈值，资料无规则时保留原规则待决，只询问有权提供者，不重问来源或发明默认值。

仅“付费推理”、技术词和假想未来外部路径不准入新的外发决定。没有具体路径且绑定被阻塞时，只展示
当前禁止联网/外发的守卫，不计预算、不阻止 design-only 确认；出现真实可信路径后再带 provenance
更新。该守卫不构成外发授权，未决外发边界继续独立阻止执行，不吞掉无依赖的其他选择。

### 能力与运行投影

`capabilityImplementationMapping` 要求可信业务候选、最小运行权限、每项职责一个资源；角色存在、
职责或质量门不自动产生资源。无独立能力时零资源；不同已确认运行职责才组合 Skill、Custom Tool、
Plugin 或 MCP。Skill 以可复用方法/SOP/脚本为边界，Tool 是主动调用的 JS/TS，Plugin 是事件行为，
MCP 才连接外部系统。Plugin 保持 package-wide，不伪装成角色资源。

业务卡确认每项能力的名称、范围、触发/调用、输入输出、副作用、权限/成本/运行前提、质量门、实现
状态与来源。用户委托技术载体选择时，边界不变不再增加载体类型确认；具体预览与实际写入分开。
生成授权只覆盖当前包的已确认投影及默认本地交付，不授权启用、下载、外部连接、执行生成代码或发布；
生成后普通 Agent 运行不改写资源映射。

`executionLayerMapping` 保持固定步骤所有权：脚本拥有全部步骤时不另造编排层；只有另行确认的
输入准备、调用、状态检查与验收 SOP 才有独立 Agent 编排。`roleAutonomySelection` 保持逐角色显式
权限基线，Workflow/Phase 不改变静态权限；旧包只读/安装的临时 bounded 只产生 warning，不能用于
结构性修改的隐式授权。

顶层 `agentSkillsSpecification` 继续以官方页面为格式权威、固定官方快照为交叉验证来源；强制项
失败阻断，建议项只报 warning。顶层 `expertRuntimeProjection` 继续固定唯一 mode: all 命令入口、
subtask: true 和 steps；旧 max_turns/maxTurns 仅输入兼容，新包不生成 temperature/top_p，
options 也不得绕过。相应真源、生成器、validator、Reference 与 Eval 不得各自扩展。

### 其他共享合同

`creationTargetSelection` schema 3 定义新建、修改后的交付和安装默认进入对应版本的个人目录。完整宿主合同优先；两项宿主变量都不存在时，按显式版本、开发模式和安装版环境标识解析。只有版本仍不明时才问一次 dev/uat/prod，不强制询问目录，也不因业务设计变化重新选择有效目标。显式 `workspace`、`custom` 和“仅生成”继续有效；无宿主且版本不明不得静默回退 prod。

路径、安装命令及三层证据见 [个人专家安装与可见性](personal-installation.md)。`ExecutionContext` 记录实际 output root、路径来源和 target mode；`expert.json` 不增加机器路径。个人安装发布完整包，工作区 `install_expert.py` 继续只合并运行资源。个人文件安装、真实产品 reader 发现和 UI 展示独立记录，不能把 `installable` 或 `config-loadable` 当作个人卡片或 Runtime 证据。既有 CLI gate、evidence level、receipt 格式与 hash domain 不因此扩展。

`reservedCommands` 是命令保留名真源。生成器和 validator 从经验证的 host capability 解释命令注册表，
缺少该证据时至少拒绝合同列出的已知 server built-in；不得在 Python 模块中维护另一份名称副本或把
目标 OpenCode 版本硬编码进 manager contract。

`findingCatalog` 是 legacy validation message 到稳定 finding code、phase、root cause 和 remediation 的
唯一映射真源；`finding_catalog.py` 只编译并消费该对象。fallback code 同样来自合同，Python 不再
维护第二份 code/规则副本。

`trustedConversionAdapter` 当前只定义 Desktop host adapter 边界，`implementationStatus` 保持
`defined`。输入必须绑定源文件 SHA-256 与类型；输出必须绑定转换产物 SHA-256、页/表/幻灯片锚点，
以及 provider id/version/hash。Manager 不直接执行 `parse-document`、`uv`、包内脚本或任意
LibreOffice 路径；没有通过 provenance 和 Runtime 证据验证的 Desktop adapter 时，稳定返回
`conversion-required`，不得声称已转换或已验证。

`check_environment.py --feature all` 包含 `config-load`；未显式提供 sidecar 时，在 module、command、
execution-context 检查前返回 schema v2 `ENVIRONMENT_SIDECAR_REQUIRED` 和 exit 2。显式 sidecar
的 preflight 只检查路径身份和可执行属性，不执行 sidecar。

### 可核验证据

`asked_via` 只说明 Agent 的会话记账，不能证明宿主实际没有换渠道。渠道去重、零副作用和默认
个人目录无冗余问题等断言须读取覆盖完整的独立 host event ledger；缺少事件类别时准确标为
`not-verified`，不能从对话中未提及动作推断为 0，也不能把 Skill 文本或助手自述当 host evidence。

执行记录保留完整多轮 transcript、实际 suite、重复次数、宿主与未运行 gate；指标有真实来源才填，
缺失时间/token 为 null 且 not-verified，不用文本长度估算。交互回归应覆盖只读预览、状态差异、
实质变化后重新确认、阻塞恢复、逐角色预算和依赖前沿，实际授权与副作用仍以宿主记录验收。

这些是 Agent 行为合同，不是可信用户确认凭证。`create_expert.py` 不验证聊天历史，模型写出的确认
字段不能证明用户操作。未来 Desktop 强门必须由 host attestation 绑定 user event、proposal/session id 和 manifest hash，
不能复用 session-only ledger 冒充；
当前不能声称有这种强制保障。静态评测、文件安装、产品 reader 发现、UI 与业务 Runtime 的证据
继续分别报告，离线 reader 不证明当前 UI 已刷新。

## 退出码

以下退出码是 schema v2 全入口迁移完成后的目标合同。当前 Candidate 只在已经集中迁移的入口
执行该映射；未迁移入口不得据此宣称统一 CLI 合同已完成。

集中 CLI emitter 在写入真实 `sys.stdout` 或 `sys.stderr` 前按机器合同将流重新配置为 UTF-8，
使 human/JSON 输出及脱敏诊断不依赖 Windows ambient code page。测试或嵌入调用方显式传入的
`TextIO` 不会被重配置，其编码与解码仍由该调用方负责。CI 的 `PYTHONUTF8=1` 固定文件读取和
子进程默认编码，是宿主环境门，不替代 emitter 的标准流合同。

- `0`：请求的 gate 通过；
- `1`：合同或安全 finding；
- `2`：参数、环境或版本合同错误；
- `3`：管理器内部异常；
- `4`：请求了策略禁止的运行操作。

warning 不使进程失败。
