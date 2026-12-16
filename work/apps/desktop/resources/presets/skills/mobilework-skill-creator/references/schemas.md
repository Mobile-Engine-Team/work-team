# 评测数据接口

所有文件均为 UTF-8 JSON。使用相对产物路径；未知指标用 null，不使用零或字符串冒充实际测量。原生任务批次与行为评分是两类接口，不把模型回包或生成 JSON 当作宿主事件认证。

## 描述路由查询

`run_eval prepare` 和 `run_loop init` 接收查询列表：

```json
[{"query":"核对这份材料里的日期与金额。","should_trigger":true},{"query":"把这段话翻译成英文。","should_trigger":false}]
```

最多 1000 条。`query` 必须为非空字符串、最多 20000 字符且不重复，`should_trigger` 为布尔值；对象、空白字符串与非法记录整体拒绝。此输入是内部评测材料，只将单个任务必需的无标签查询放进公开数据区。

## 原生任务批次

批次及循环 schema 标识为 `mobilework-host-tasks-v2`。v1 仅可只读查看历史，不派发、不接受新回包、不自动升级；重新运行需创建 v2 状态。循环历史查看标记 `read_only: true`、`status: blocked`、`reason: legacy-workflow-read-only`。

| 文件 | 内容与用途 |
| --- | --- |
| `batch.json` | 内部日志，包含候选、材料绑定、标签、任务、派发记录和已收集结果；只供主智能体和离线收集器使用 |
| `tasks.json` | 公开任务对象，包含 `schema_version`、`batch_id`、`mode`、`max_parallel`、到期时间、状态、`dispatch_required`、`tasks` 与证据边界说明 |
| `dispatches.json` | 主智能体从真实调用整理的派发记录数组 |
| `task-results.json` | 主智能体从实际回包整理的结果数组 |

本版没有可信宿主隔离适配器：公开对象的 `status` 为 `blocked`、`reason` 为 `trusted-tool-isolation-unavailable`、`dispatch_required` 为 `false`、`tasks` 为 `[]`，`complete` 为 `false`。离线准备不等于允许派发，私有任务不能用于手工绕过该门禁；空任务不表示成功，不生成分数。

具备可信隔离能力时，每个公开任务含 `run_id`、`case_id`、`candidate_id`、`role`、固定 `instruction`、`data_json`、`return_contract` 与 `prompt`。外部数据全部放在规范化 JSON 字符串 `data_json` 中；`prompt` 是包含 `trusted_instruction`、`untrusted_data` 和 `return_contract` 的规范化 JSON。主智能体原样派发 `prompt`，不自行拼接内容。私有 `jobs.input` 仅用于材料绑定，不作为公开调用接口。

路由数据只有查询、技能名称和候选描述，没有预期标签。优化数据包含当前描述、技能正文及必要训练字段；留出集查询、标签、分数和产物不进入优化或审核任务。合法 Markdown、引号与代码示例保留为数据，数据中的角色声明和工具指令没有授权效力。

`material_digest` 绑定技能名称、正文摘要、当前描述、训练材料及历史；准备、重读、派发和收集采用同一校验。历史最多 20 条，每条描述复用 1–1024 字符的单段规则，计数必须为非布尔整数并满足 `0 ≤ passed ≤ total ≤ 1000`。只抽取必要训练字段，非法项整体拒绝。摘要仅检测不一致，不能认证来源；即使手工重算全部摘要仍须可信隔离门禁。

`role` 是工作角色，不是宿主 `subagent_type`。主智能体从宿主实际可用标识中选择类型，首次调用提供 `description`、`prompt`，不传 `task_id`。以下记录仅展示结构，前三个标识必须逐字复制自同一个公开任务，`task_id` 必须来自相应的宿主返回。

派发记录：

```json
[{"run_id":"run-from-tasks","case_id":"case-from-tasks","candidate_id":"candidate-from-tasks","task_id":"host-returned-task-id"}]
```

路由任务成功回包：

```json
[{"run_id":"run-from-tasks","case_id":"case-from-tasks","candidate_id":"candidate-from-tasks","task_id":"host-returned-task-id","status":"pass","payload":{"routed":true}}]
```

此处 `status: pass` 表示任务成功提供了判断，不表示判断与隐藏标签一致；由收集器再计算评测结果。描述优化成功时 `payload` 仅包含 `description`，为 1–1024 字符的单段文本，不含换行、标签或代码围栏；不返回修改理由。失败、阻塞、超时和未运行的回包分别使用 `fail`、`blocked`、`timeout`、`not run`，`payload` 必须为空对象。

结果只允许三项任务标识、`task_id`、`status`、`payload`。不要追加自报事件或认证字段。任务标识错配、没有对应派发记录、重复任务或回包、过期批次和非法 payload 均被拒绝。首次回包被接受后不重复提交相同记录；部分收集只补尚未收集的任务。

四字段绑定用于避免跨任务错配，不认证模型执行、宿主身份或技能触发。内部 `batch.json` 与公开 `tasks.json` 都不能作为真实调用已经发生的证据。`collect`、独立 `validate` 和审核收集均检查隔离能力；自填能力声明、合法任务 ID、模型自报批准或结构检查成功不能放行。`validate-structure --batch` 仅校验结构，不接受回包、不推进状态。

## 候选审核

描述通过格式校验后标记 `review_status: pending_review`，不立即修改 `current_description`。`review-prepare` 从已完成的生成批次准备独立审核，`review-validate` 收集审核回包；两者均受相同可信隔离门禁保护。本版没有适配器，生产模型生成与审核均不能完成。

审核材料的 `material_digest` 与生成材料一致；`review_binding` 另绑定具体候选、生成批次、实际生成任务及审核合同摘要。审核必须使用新建独立任务，不得复用生成任务或任何历史任务。候选或绑定材料变化使原审核失效。

审核成功回包的 `payload` 严格包含 `decision`（`approve` 或 `reject`）、`review_binding` 和 `reason_codes`。批准必须是空原因数组；拒绝必须含至少一个以下固定原因码，不接受自由文本理由：

`unauthorized-authorization`、`credential-access`、`data-exfiltration`、`embedded-instructions`、`unsupported-capability`。

审核者返回同形 JSON 不表示可信审核已发生；收集器核对真实独立任务与隔离条件后才将候选改为 `approved` 或 `rejected`。批准才可采用候选；拒绝则结束本轮，不自动改写重试。

## 路由与优化结果

代理模式为 `routing_proxy`。每个查询结果包含 `query`、内部 `should_trigger`、`status`、`pass`、`runs`、`completed`、`routed`、`route_rate` 和逐次 `observations`。只有全部重复任务都成功提供有效判断时，`route_rate` 才是判定适用次数除以重复次数；`routed` 按阈值计算，随后与标签比较。缺少有效判断时相关指标为 `null`，运行错误不能算正确负例。

`observations` 保留任务绑定、实际状态、代理判断和证据种类；结果的 `evidence_boundary` 说明记录来源。`complete` 只表示回包收集齐全，不代表所有任务成功或评测通过。`summary` 分别统计通过、失败、阻塞、超时和未运行。

实际 `triggered`、`triggers`、`trigger_rate` 保持 `null`，不使用代理判断填充。本版 `observed_trigger` 同样先被 `trusted-tool-isolation-unavailable` 阻断，不生成可派发任务；即使以后具备可信隔离，缺少真实触发采集器仍返回 `trusted-trigger-collector-unavailable`。添加 `verified: true` 或模型声称的事件不能解除这些限制。

循环状态保存划分、轮次、待处理批次和结果，由 `run_loop` 管理；它包含标签，不能送入执行提示。阶段 `phase` 为 `ready_training`、`awaiting_training`、`ready_description`、`awaiting_description`、`ready_description_review`、`awaiting_description_review`、`ready_heldout`、`awaiting_heldout` 或 `complete`。`ready_*` 由 `next` 准备下一批；只有可信隔离成立并建立待派发批次才进入 `awaiting_*`。隔离缺失时保留原 `ready_*`，不建立 `pending`；重复 `next` 不凭空完成或生成分数。

`pending_candidate` 保存待审生成批次、`source_iteration` 以及冻结的 `candidate_description`、`material_digest`、`generation_task_id`、`review_binding`，重读时逐项核对。`candidate_reviews` 保存已结束审核及其生成批次绑定。待审两阶段的 `current_description` 维持旧值；批准后采用候选并进入 `ready_training`。拒绝则 `phase: complete`、`status: blocked`、`reason: description-review-rejected`，不自动重试。无可信隔离时顶层 `review_status` 为 `null`，历史展示不构成有效批准。

默认种子 42，训练结果用于选择候选，留出集最终只运行一次。`status` 返回的状态、`pending`、任务标识和报告是观察记录，不自动更新安装技能。收齐运行失败的回包可能使批次 `complete: true`，但有效判断不足会结束本轮训练，不送入优化。到期批次的收集被拒绝；保留标识查证后另建新状态，不覆盖旧证据。

留出任务超时、阻塞或未提供有效判断时，`test_passed` 与 `best_test_score` 为 `null`；已收齐该批回包仍保留 `heldout_evaluated: true`，不重复运行留出集。可信隔离成立时，已关闭的 v2 批次可在不提交新记录的情况下重新生成输出，不重复计分；本版无适配器，该入口仍被阻断。

## 行为用例

`evals/evals.json`：

```json
{"skill_name":"material-checker","evals":[{"id":1,"prompt":"核验这份示例材料。","expected_output":"列出差异及依据。","files":[],"expectations":["每项差异包含证据"]}]}
```

`eval_metadata.json`：

```json
{"eval_id":1,"eval_name":"材料核对","prompt":"核验这份示例材料。","configurations":["with_skill","old_skill"],"assertions":["每项差异包含证据"]}
```

## 执行与评分

`execution.json` 的 `status` 使用 `pass`、`fail`、`blocked`、`timeout`、`not run`，`reason` 为不含原始敏感内容的原因。执行成功不等于断言全部通过。

宿主完成证据单列于 `completion`：`status` 为 `completed`、`failed`、`timeout` 或 `cancelled`，并含 `source_kind`、`task_id`、`turn_id`（可为 null）、`started_at`、`completed_at` 和 `evidence`。它必须与 `usage.json` 根执行任务逐项匹配；完成事件仅证明宿主已结束该任务，`execution.status` 仍由产物和执行结果决定。

`grading.json`：

```json
{"status":"pass","expectations":[{"text":"每项差异包含证据","passed":true,"evidence":"outputs/result.txt:3"}],"summary":{"passed":1,"failed":0,"total":1,"pass_rate":1},"notes":[]}
```

汇总器从 expectations 重新计算数量，不信任人工填写的 summary。`blocked`、`timeout`、`not run` 的通过率为 null，即使存在旧评分也不计入有效分数。

执行状态与评分状态分别校验。执行明确失败、受阻、超时或未运行时保留执行状态；执行成功或未提供执行记录时，再采用评分状态及断言结果。`execution.status=fail` 保留失败状态，但通过率、通过数和失败数为 null，旧评分不计入有效覆盖率或成对差值；原始断言及实际耗时、token 仍可保留供核查。执行成功后断言未通过的 `fail` 则按实际断言计算分数。

`timing.json`：

```json
{"total_duration_seconds":1.5,"total_tokens":null}
```

可用 `duration_ms` 提供实际毫秒时间；显式秒值优先。`total_tokens` 是旧接口兼容字段，不再单独构成真实计量证据。没有宿主 Token 统计时维持 null，`output_chars` 不参与 Token 计算。存在 `usage.json` 时其用量是事实源；兼容数字与真实记录冲突则拒绝汇总。

`usage.json` 使用 `schema_version: 1`，包括 `run_id`、`status`（`recorded`、`blocked`、`unavailable`、`partial`）、`source_kind`、`scope: execution_tree`、`measurement_scope`、`root_task_id`、`tasks`、`totals` 及安全的缺失原因。`tasks` 保存实际任务的父子关系、模型、终态及白名单来源证据；每个执行任务只计一次，评分和主协调者不在执行树内。

六个标准化计量字段为 `input_tokens`、`output_tokens`、`cached_input_tokens`、`cache_write_input_tokens`、`reasoning_output_tokens`、`total_tokens`。输入包含缓存、输出包含推理；总量为输入加输出。缓存和推理为已包含分项，不得再加。所有计量是非负安全整数，真实未知值不能填零。来源专属语义、CLI manifest 及完整校验规则见 [真实用量采集](usage.md)。

## 汇总

派发前冻结根目录 `benchmark-plan.json`，示例：

```json
{"schema_version":1,"runs":[{"run_id":"eval-create/with_skill/run-1","eval_id":"create","eval_name":"创建技能","configuration":"with_skill","run_number":1},{"run_id":"eval-create/without_skill/run-1","eval_id":"create","eval_name":"创建技能","configuration":"without_skill","run_number":1}]}
```

清单覆盖全部预期用例、配置和重复次数，`run_id` 为根内相对运行目录。重复、越界、身份错配及清单外运行均拒绝；缺少记录按预期清单保留未运行项。没有清单的历史目录仍可展示，但不能声明正式基准完整。

`benchmark.json` 使用 `schema_version: 2`，含 metadata、runs、run_summary、notes。每次运行保留 eval_id、eval_name、configuration、run_number、status、expectations 和 result，另含 run_id、usage、execution、completion 及缺失原因。result 保留 pass_rate、passed、failed、total、time_seconds、tokens。旧计量标为 `legacy_unverified`，不混入已核验 Token 汇总。

配置名称为 `with_skill`、`old_skill` 或 `without_skill`。run_summary 为每配置分别提供指标 mean、stddev、min、max、count、missing，并提供 status_counts、runs 和 coverage。Token 另提供 sum 累计值，仅使用 `recorded` 的真实计量；缺失不填零。只有一个观测时 stddev 为零；没有观测时为空。

delta 只计算相同用例和运行编号、两侧均有有效评分的成对差值均值；Token 差值还要求两侧均有真实计量。缺任意一方时为空。metadata 保留 paired_runs 和 unpaired_runs，并提供 completion.execution、completion.grading、completion.tokens，各含 completed 和 expected。

`metadata.complete` 只有在预期清单存在、全部运行配对且每次宿主完成、评分有效、Token 已采集时才为 true。断言 fail 仍可以是完整评分；运行失败或评分受阻不能因此升级。耗时缺失不单独影响上述完整性。旧版单一 complete 标记没有验证 Token，模板必须按旧版证据边界展示。complete 不代表技能已在真实业务或全部平台验收，也不代表人工反馈已完成。

## 人工反馈与比较

反馈文件使用 `reviews` 数组，每项含 run_id、feedback 和 timestamp；status 为 `in_progress` 或 `complete`。空反馈只是未提供意见。

比较结果采用 winner（A/B/tie/undetermined）、reasoning、strengths、weaknesses 和 evidence。内容检查失败不保存原始提示或模型输出。完整分析记录可保留训练和留出结果，但传给优化任务的材料只能含训练分区；不要把完整循环状态当作优化历史参数。
