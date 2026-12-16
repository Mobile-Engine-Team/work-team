# 评测与迭代

用相同输入比较两种执行方式，先检查能否完成任务，再检查是否有提升。行为评测、描述路由代理、真实触发和人工审阅分别记录，不能互相替代。模型任务由主智能体调用 MobileWork 原生 `task`，Python 只准备和收集文件。

## 行为评测

将用例写入 `evals/evals.json`。每个用例包含唯一 ID、任务提示、预期产物、授权输入的相对文件清单和客观断言。以安全的合成材料覆盖主流程、配置保留、危险输入拒绝；模型和测试资料不携带真实身份或凭据。该文件是内部评测资料，不能整体发给执行者。

本创建器提供固定配方 `mobilework-eval-inputs-v1`，分别覆盖创建、合法配置更新、认证配置拒绝、损坏 YAML、越界链接五个用例。在技能源树之外的已授权 scratch 目录生成：

```bash
python3 -m scripts.generate_eval_inputs --scratch-root /absolute/evaluation/scratch
```

生成器创建独占随机子目录，普通文件的 bytes 和路径由配方固定；`manifest.json` 记录配方版本、每个输入的 SHA-256/大小、链接配方及各用例材料状态。目录随机名不进入输入与清单字节。定义 `evals/evals.json` 随本创建器分发，因此安装后也可生成；它含评分信息，不作为执行任务包发送。合成秘密与危险链接只在 scratch 子目录内生成，链接的目标哨兵也在同一 scratch 中；不得把运行产物复制回技能或分发包。链接创建受权限限制时第 5 项记为 `blocked`，其他材料仍可使用；`ready` 仅表示材料就绪，未证明被测行为通过。

`execution-tasks.json` 采用字段白名单，仅含提示、授权输入、输出位置和材料状态；每次只交付对应执行者的一个条目。`private/grader-cases.json` 保留预期产物与断言，仅供评分者使用，不把整个生成目录挂给执行者。生成器的随机目录与角色分区不等于操作系统沙箱，实际可见范围仍需宿主落实。各轮使用新的生成目录并冻结清单，运行后按清单复核原始输入；不要原地改写后仍宣称输入相同。

采用统一目录：

```text
iteration-1/
  eval-create/
    eval_metadata.json
    with_skill/run-1/
      outputs/
      execution.json
      grading.json
      timing.json
      usage.json
    old_skill/run-1/
      outputs/
      execution.json
      grading.json
      timing.json
      usage.json
```

新建技能将 `old_skill` 换成 `without_skill`。也支持直接把结果放在配置目录下，省略 `run-1`。元数据应先写好，包括期望运行的 configurations；在根目录冻结 `benchmark-plan.json`，逐项列出每个预期用例、配置及重复运行。尚未运行的配置保留 `execution.json`，状态为 `not run`。清单不能依据实际返回的成功记录缩减，变更输入需新建明确版本，不追溯覆盖旧结果。

派发前按 [真实用量采集](usage.md) 预检明确指定的来源路径和结构。v1.16.2 原生 `task` 不直接返回 Token，不能要求执行模型补写；先确认可采集的宿主记录。没有可用来源时停止依赖计量的正式评测，保留 `blocked`。已获授权的离线开发检查可单列执行，不冒充正式基准。

主智能体依据 [原生任务合同](mobilework-task.md)，用当前宿主有效的 `subagent_type` 分配任务，并附 [执行指令](../agents/executor.md)。执行提示只包括任务、授权输入、技能条件和输出位置，不包括预期产物答案、触发标签、断言和其他运行结果。

每个用例、配置和重复运行都创建新任务，首次调用不带 `task_id`。保持任务和输入一致，使用各自写入目录，不并发写被测技能。可独立的用例按宿主并发上限成对分批。不要把含敏感文件的原项目作为整个评测工作区。任务提示对写入目录的限制不等于宿主已经强制隔离。

同一任务返工才复用返回的 `task_id`，保留首次执行和返工证据；正式重复评测仍起新任务。返回不明确时先核实任务状态，不盲目重复派发。

记录实际执行状态。协调者将真实派发标识与宿主完成事件、逐任务用量绑定后收集到 `usage.json`；`execution.json.completion` 从同一宿主证据抽取，不能以产物存在代替完成事件。执行子任务逐项关联且各计一次，评分和主协调者用量不计入执行基准。实际耗时注明来源；保留既有墙钟时间时不把它解释成模型响应时间。计量缺失维持 null 和具体原因，不估算。主智能体检查产物后，另起全新任务按 [评分指令](../agents/grader.md) 评分；评分者可读取断言和证据，不复用执行者上下文。按 [分析指令](../agents/analyzer.md) 分析，必要时另起任务按 [比较指令](../agents/comparator.md) 盲测。角色文件不注册 `subagent_type`。

正式完成要求预期运行、配对评分和真实 Token 均齐备。执行完成、评分有效、Token 完整分别报告；正常执行但断言不通过仍可形成完整评测。历史补录只消费原任务证据，不能用重跑计量代替旧用量。修订输入时保留旧报告，新汇总显式选择本轮有效运行，不能把新旧尝试重复计数。

```bash
python3 -m scripts.aggregate_benchmark /absolute/evaluation/iteration-1 --skill-name material-checker
python3 eval-viewer/generate_review.py /absolute/evaluation/iteration-1 \
  --skill-name material-checker --benchmark /absolute/evaluation/iteration-1/benchmark.json
```

查看器仅向本机提供服务。结束后仅停止本次启动的服务进程。用 `--static /absolute/evaluation/review.html` 导出离线页面；静态反馈下载为 JSON，不能把“已导出”当成服务端保存。

第二轮可用 `--previous-workspace` 对照此前产物与反馈。将改动连接到具体证据，复验受影响场景，不针对单个措辞过拟合。用户未提交反馈时，保留“待审阅”，不要解释成认可。

## 描述路由与真实触发

查询集为对象列表，每项包含 `query` 和布尔 `should_trigger`。选择容易混淆的相邻任务作为负例。界面与收集器均按 Python `str.strip()` 去除首尾空白，按剩余字符串精确区分查询，不做大小写折叠或 Unicode 归一化；空项与重复项必须修正，不能静默去重。查询集和 `batch.json` 属于内部资料；可派发时只使用本次公开任务的固定 `prompt`，不自行拼接正文、查询或其他回包，不把整个任务清单交给每个评测者。

用 `scripts.run_eval prepare` 离线生成批次。描述生成、路由代理评测和候选审核均须先有可信宿主无工具隔离保证；本版没有适配器，公开任务为 `[]`、`dispatch_required=false`、原因 `trusted-tool-isolation-unavailable`，不调用原生 `task`。不得从私有批次手工构造任务绕过阻断。具备可信能力后的实际调用和回包才可用于 `collect`，格式与绑定不能独立认证执行。命令参数与绑定结构分别见 [原生任务合同](mobilework-task.md) 和 [数据结构](schemas.md)，角色规范见 [触发评测指令](../agents/trigger-evaluator.md)。

`routing_proxy` 只判断候选描述是否适用于查询，字段为 `routed`、`route_rate` 和代理判断准确率；本版隔离阻断时不生成分数。实际 `triggered` 与 `trigger_rate` 均为 `null`。本版本也无可认证的宿主自动触发事件采集适配，`observed_trigger` 直接记录 `blocked`，不能凭任务完成、技能名出现或自报事件升级为真实触发通过。

`blocked`、`timeout`、`not run`、运行错误和证据不完整不能算“不触发正确”。运行成功但判断与标签不符是评测不通过，不能修改标签迁就结果。完整技能行为仍须单独评估。

## 描述迭代

先固定训练与留出划分，再开始优化。`scripts.run_loop init` 保存种子、分区和轮次；`next` 准备本阶段材料，只有通过隔离门禁才能建立待派发批次。本版缺少能力时维持 `ready` 阶段，不建立等待任务，不因空任务判定完成。`status` 查看结果；状态锁和已准备批次记录用于避免重复派发，不手改状态绕过检查。

优化任务遵循 [描述改进指令](../agents/description-optimizer.md)，只接收通过共同校验的技能正文、当前描述、训练反馈和历史。留出集查询、标签、分数和含它们的完整状态均不能传给优化者。独立入口 `scripts.improve_description prepare`、`validate` 和循环使用相同材料及隔离校验；`validate-structure` 仅做离线结构检查。

格式通过只生成 `pending_review` 候选，当前描述保持旧值。候选需经 [独立审核](../agents/description-reviewer.md) 且受相同隔离门禁保护；可信审核批准后才采用，拒绝则结束本轮，不自动改写重试。v1 状态只读查看，重新运行须创建 `mobilework-host-tasks-v2` 状态，不能沿用旧回包自动升级。

候选按训练结果选定后，留出集仅评测一次，用于报告观察到的泛化表现，不回流到描述优化。需要继续修改时，先结束本轮并另建独立评测安排，不能反复查看同一留出集后仍称其独立。

交付按证据列出离线流程是否通过、MobileWork 原生 `task` 是否实际执行，以及真实触发仍为阻塞的边界。当前会话的其他委派工具或合成回包只能验证准备、收集和状态逻辑，不能替代原生宿主验收。
