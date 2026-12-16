# 宿主 Token 采集合同

本模块仅离线读取协调者明确绑定的宿主来源。它不调用模型、不读取登录配置、不扫描用户目录，不把执行者正文中的数字当用量；也不把父会话、评分者或主协调者的用量并入执行基准。

## 预检、绑定与采集

派发正式评测前，先对同一宿主的已知计量记录做只读预检，确认该来源能提供真实计量；预检不是未来任务一定成功或有计量的保证。任务返回标识后，将每次运行绑定到明确的日志文件与轮次或独立 session，再采集。缺少可读来源时返回 `blocked`，应先解决来源问题，不让执行者在结果中自填 Token。

绑定文件由协调者保存在私有验证目录。`source_root` 是授权的绝对根；`files` 只接受明确的相对文件白名单，不接受目录扫描、通配符或自动找库。每个文件必须被任务绑定使用。

```json
{
  "schema_version": 1,
  "run_id": "eval-B05/with_skill/run-1",
  "source_kind": "codex_rollout",
  "source_root": "/absolute/authorized/host-records",
  "files": ["day/executor.jsonl"],
  "root_task_id": "task-1",
  "tasks": [{
    "task_id": "task-1",
    "parent_task_id": "coordinator-1",
    "source_file": "day/executor.jsonl",
    "turn_id": "turn-1",
    "expected_agent_path": "/root/executor"
  }]
}
```

```bash
python3 -m scripts.collect_usage preflight --manifest /absolute/private/binding.json
python3 -m scripts.collect_usage collect --manifest /absolute/private/binding.json \
  --output-root /absolute/evaluation/eval-B05/with_skill/run-1
```

`preflight` 不写文件；`collect` 在同一输出资源锁内读取、合并并分别原子写入 `usage.json` 和 `execution.json.completion`。原执行状态和自定义字段保留。没有执行结果时创建 `status: "not run"` 和 `reason: "execution-outcome-not-collected"`；宿主任务结束本身不证明产物通过。已有完成证据冲突、已记录用量不同或检测到原始内容变化时拒绝覆盖。尚在运行的计量可以沿同一任务绑定继续采集，完整记录不能静默替换。

两个输出文件不是多文件事务；中断时可按同一绑定重试，未齐备时汇总保持不完整。锁保护遵循协议的同宿主写入，不能据此承诺无最后检查后的非协作竞争；同一运行目录禁止 Windows/WSL 混合并发写入，见 [平台与运行前提](platforms.md)。退出码 `0` 表示 `ready` 或 `recorded`，其他状态为 `2`；CLI 诊断只给安全规则，不输出原始异常、绝对路径、正文或凭据。

## 统一用量格式

`validate_usage(value, expected_run_id=None)` 返回已校验的独立 JSON 对象；格式、关联、数值或证据不合法时抛出 `SafetyError`。`collect_usage(manifest)` 只读返回对象；`execution_completion(usage)` 返回根任务完成证据或 `null`。

`usage.json` 的字段如下：

- `schema_version: 1`；`status` 为 `recorded`、`partial`、`unavailable`、`blocked`。非 `recorded` 必须带固定规则 `reason`；未知数字为 `null`，不能补零。
- `run_id` 为相对运行目录唯一 ID；`source_kind` 为 `codex_rollout`、`mobilework_sqlite` 或 `host_json`。
- `scope: "execution_tree"`；`measurement_scope` 为 `host_turn` 或 `recorded_session_steps`，明确计量覆盖范围。
- `root_task_id` 和 `tasks` 保存执行树；根任务可以有显式绑定的外部协调者，其他父任务必须在树内。拒绝重复任务、环、失联节点和运行期之外启动的子任务。
- 每个任务包含 `task_id`、`parent_task_id`、`turn_id`（session 来源为 `null`）、`model`、带时区的 `started_at`/`completed_at`、`completion_status`、六项计量及 `evidence`。
- `completion_status` 为 `completed`、`failed`、`cancelled`、`timeout` 或 `running`。`recorded` 要求全树都有宿主终态和计量；宿主失败也可以有真实消耗。
- `evidence` 只保存来源相对文件名、SHA-256、session ID、行号/记录序号/step 数和完成事件 ID。禁止正文、账号、绝对路径或任意附加键。

六项计量在每个任务中平铺，在顶层 `totals` 中按任务恰好相加：

| 字段 | 口径 |
| --- | --- |
| `input_tokens` | 输入总量，已包含缓存读取和写入 |
| `output_tokens` | 输出总量，已包含推理输出 |
| `cached_input_tokens` | 输入中的缓存读取子集 |
| `cache_write_input_tokens` | 输入中的缓存写入子集 |
| `reasoning_output_tokens` | 输出中的推理子集 |
| `total_tokens` | 仅 `input_tokens + output_tokens` |

所有已知值必须是非负整数，最大为 JavaScript 安全整数 `2^53-1`。缓存两项之和不能超过输入，推理不能超过输出。可选任务字段 `provider_total` 单独保留供应商总数，不替代标准化总数。

`execution.completion` 保存 `source_kind`、`task_id`、`turn_id`、`started_at`、`completed_at`、`status` 和相同的 `evidence`；其中 `status` 对应根任务的 `completion_status`。它与既有 `execution.status` 分开，后者描述产物执行结果。

## 三种来源

### Codex 子代理记录

只接受 `session_meta.source.subagent.thread_spawn` 能核实任务 UUID、父线程 UUID 和 `expected_agent_path` 的日志。显式绑定 `turn_id`，从 `task_started` 到宿主终态读取用量；其他轮次只用于确定累计基线，不能混入任务统计。

每次 `token_count` 先严格核对累计值和单调性；有实际增量时，再严格验证增量等于 `last_token_usage`。累计值不变的通知不计费，其 `last_token_usage` 可能是上下文压缩估算，不据此增加或替代真实用量。最后得到选定轮次的真实增量，缓存与推理不重复相加。仅原始 Codex 协议允许缺省的 `cache_write_input_tokens` 规范化为零；其他分项和规范化后的六字段仍必须存在。

宿主 `task_complete` 是轮次结束事件，也可能携带 `error`。存在非空值（非 `null`）的错误字段时，完成状态记为 `failed`，保留实际 Token，不输出错误正文；旧的成功评分不能覆盖宿主失败。缺少模型、任务起点、计量或终态保持受阻/不完整。

子任务必须同时有父任务的成功 `spawn_agent` 回执路径，以及白名单子日志的真实父子元数据。缺失子日志、不匹配回执或无法识别的派发格式拒绝完整采集。当前适配器每个子线程只计一个显式轮次；发现 `followup_task`/`resume_agent` 会返回 `blocked`，避免漏掉复用子线程的额外用量。

### MobileWork v1.16.2 SQLite

绑定文件增加 `mobilework_version: "1.16.2"`，`source_kind` 改为 `mobilework_sqlite`；文件为明确的 `.db`/`.sqlite`/`.sqlite3`，任务 `turn_id: null` 且不含 `expected_agent_path`。每个独立 session 应只承载一次评测运行，适配器不会猜测 session 内哪些轮次属于用例。

该版本 `task` 回执没有 Token。适配器只支持**已静止、无 sidecar 的 rollback 数据库**：

1. 使用所选文件后端锚定指定普通文件，拒绝软/硬链接、Windows reparse point 及身份变化。获取覆盖 SQLite 锁区间的源文件共享锁；锁冲突即 `blocked`。Windows 原生锁与 POSIX 锁不能假定跨 WSL 互通，不支持混合宿主并发读写同一来源。
2. 前后检查没有 `-wal`、`-shm` 或 `-journal`，拒绝 WAL 文件头。限制单源 10 MiB、唯一源总量 50 MiB。
3. 将受限字节只放入内存，使用 `sqlite3.Connection.deserialize`；SQLite 不按原路径重新开库。关闭扩展、开启 `query_only` 和 `trusted_schema=OFF`，只许可固定白名单读取及 JSON 标量提取。
4. 核对官方版本中的 session/message/part 普通表与必需列类型；拒绝 view、虚拟表、生成列和未知结构。固定参数查询仅绑定指定 session 及其子 session 标识。
5. 只读取五桶计量、模型、时间、完成字段和 `step-finish` 白名单字段，不导出原始 `data`。校验 session 五桶等于已落盘 steps 之和。供应商缺失 usage 在引擎内可能变为零，因此无 step 或任一步五桶全零时拒绝宣称真实零消耗。

同一来源数据库绑定多个执行任务时，每次稳定读取产生的 SHA-256 必须一致；任务之间来源变化即 `blocked`，不能将两个不同快照中的计量混为完整执行树。

标准化方式为：`input = tokens_input + tokens_cache_read + tokens_cache_write`，`output = tokens_output + tokens_reasoning`。主总量为五桶之和；供应商 `tokens.total` 与之可能不同，独立保存。只有所有 assistant 消息结束、末条消息处于已知终态时才写完成证据；未结束工具循环保持 `partial`。

此适配读取的是仍保存的 `step-finish`，不是不可变账单；引擎删除消息或 part 后会扣减 session 聚合。它不证明覆盖未落盘或内部隐藏调用。不得运行 `checkpoint`、迁移、权限修改、`immutable=1` 或原库磁盘复制。缺少对应平台的安全文件/锁 API、内存反序列化能力或不能保证一致性时为 `blocked`。合成静止库测试不能证明真实活库安全，原生 Windows、WSL 与真实来源验收应分别依据本次证据报告。

### 脱敏宿主 JSON

只接收协调者确认来自宿主计量导出的文件；该格式不是模型回执或密码学签名。来源根与文件白名单是信任边界，不能将执行者写的 JSON 重命名后当宿主证据。

文件顶层为 `schema_version: 1`、`producer: "host-usage-export"`、`measurement_scope` 和 `tasks`。每项 task 使用上述任务计量字段，但将 `evidence` 换成 `children: [明确子任务ID]` 与 `completion_event: {id, status, timestamp}`；运行中 `completion_event` 为 `null`。完成事件必须匹配任务终态及时间。采集器添加实际文件摘要和记录位置，拒绝额外正文/配置字段、错误任务关联和未绑定子任务。

## 文件安全边界与限制

原日志和数据库仅在上述专用入口读取并提取白名单元数据，不复制到运行、预览、交付或包内。通用文件助手仍拒绝数据库和认证配置。日志原文不打印，只有输出的计量/模型/证据字段接受现有敏感内容检查；任何命中仅报告规则。该约束不能识别所有未知密钥，也不构成操作系统沙箱。

历史 `timing.json.total_tokens` 不会自动升级为真实已采集值。正式汇总应使用经 `validate_usage` 核验且任务绑定一致的 `usage.json`；缺失、受阻或未完成分别保留，不通过改页面标签获得“完成”。
