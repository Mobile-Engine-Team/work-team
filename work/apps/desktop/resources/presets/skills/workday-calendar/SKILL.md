---
name: workday-calendar
description: 管理本地法定假日、调休补班、轮休、公休/临修和个人日程，计算年度工日并生成周历或排班表。用户提到法定假日、国务院放假安排、工作日、调休、补班、年度工日、周历、轮休、排班、公休、临修、日程或空闲时间时使用。用户上传日程表、会议通知、会议安排、培训计划、值班表等文件要求生成或导入日程时使用。仅查询普通日期、设计日历 UI，或要求直接操作 Google/Outlook 等外部日历时不要使用。
metadata:
  version: "2.6.0"
license: MIT
---

# Workday Calendar

## 执行原则

- 先解析已加载 skill 的实际目录为 `<SKILL_ROOT>`，不要假定当前工作目录。
- PowerShell 环境优先调用 `<SKILL_ROOT>/scripts/run_workday_calendar.ps1`；它会验证 Python 解释器并固定 UTF-8。其他环境直接运行 `scripts/workday_calendar.py`。
- **按操作类型只走必要分支**：纯日期事实查询（周几/是否工作日/某日类型）本地规则已能回答时直接回答，不触发假日同步、不跑年度计算；周计划/周历整理只跑 `rules YEAR` 核对 + 所需范围的 `calendar`；**仅用户明确要求年度工日汇总时才运行 `calculate YEAR`**。
- 假日同步的触发条件是「任务确需日历计算（周历/排班/工日统计/排班表生成）**且**法定假日为空、来源不明或年份不匹配」，此时直接运行 `sync-cn-holidays YEAR`。该命令自行查询中国政府网、解析、交叉核验并原子保存；不要由模型拼接官方来源 JSON，也不要创建临时规则文件。**例外：文件导入日程工作流不需要假日数据**——`import-schedule` 的冲突检测只对已写入的日程事件做时间重叠核对，与法定假日无关；纯导入任务（含随导入自动产出的 HTML）法定假日库为空时也不要触发 `sync-cn-holidays`。
- 用户明确提供规则模板时才使用 `import-rules --file=...`；官方节假日同步与轮休等本地规则分开执行，前者不会覆盖后者。
- 只输出用户要求的时间范围。用户要求月周历文件时使用 `calendar YEAR --month=MONTH --format=html --output=PATH`，不要生成全年周历后再筛选。
- 需要核对规则时运行 `rules YEAR`；用户要求文件时追加 `--output=PATH`。
- 已有 CLI 导出能力的年度汇总、JSON 周历和 HTML 周历必须由脚本直接落盘；不要手工拼正文再调用通用 write、here-string 或其他写文件工具。未指定交付格式时，年度汇总默认 JSON，排班周历默认 HTML。
- 任一工具返回“安全合规检测”或“请勿重试”时，立即停止该操作。不得切换 write、PowerShell、Python 重试，不得拆分、转义或编码内容；只报告一次拦截及未完成项。

## 交互规则（Hard）

- **已确定事项不重复问**：年份、时间范围、交付格式、模板一旦在对话中明确，后续不再确认。
- **假日冲突先标注后问**：整理出的计划与法定假日/补班/轮休冲突时，先在结果中标注冲突项；只有用户必须改期或决策时才问，且集中一次问完，禁止连环多轮追问。
- **完成即收口**：任务完成后不追加「要不要可打印版 / 其他格式 / 顺便导出」类提议；用户未要求文件就不生成文件，可选格式用缺省规则（年度 JSON / 周历 HTML），不因格式确认阻塞整理本身。唯一例外见「文件导入日程工作流」第 4 步：导入成功后立即产出 HTML 交付物并登记，属于固定交付动作，不视为追加提议。
- **整理 ≠ 写入**：周计划整理输出的是计划，只有 `add` 命令返回真实回执（event_id）或 `import-schedule` 返回 `status: "written"` 才算写入日程；禁止把计划整理结果宣称为「已添加/已更新日程」。
- **恢复查重**：中断恢复后重跑事件写入前，先 `list` 已有事件对账去重，禁止重复创建同一事件。
- **未附文件时主动引导一次**：用户要求生成/整理日程但场景适合文件输入（会议通知、日程表、值班表、培训安排）且未附文件时，提示一句「可直接上传文件（Excel/Word/文本均可），我会解析后生成日程」，本条消息内不再重复提示；用户口头描述日程时直接 `add`，不强制要求上传。

## 文件导入日程工作流

用户上传文件（附件以「附件文件」路径标记出现在消息中）要求生成日程时，**全程自动执行、不询问、不等确认**（Hard）：解析 → 直接正式导入（不加 `--dry-run`）→ 生成 HTML 并用 `result_file` 登记交付物，一口气完成，最后一并汇报结果。任何中间步骤都不停下来向用户征询确认。**只根据用户提供的信息创建日程，不涉及假日流程**（Hard）：不触发 `sync-cn-holidays`、不做假日/调休冲突标注、不因假日库为空或年份不匹配而前置任何日历准备；导入内容的唯一依据是用户上传文件与对话中明确给出的信息（冲突检测仅指与已写入日程的时间重叠核对）。

1. **解析文件（用内置工具，不在本技能内实现解析）**：
   - 文本类（CSV / JSON / Markdown / 纯文本表格）：直接用读取文件工具读取。
   - Excel / Word / PPT：二进制格式，读取文件工具无法解析。优先使用对应专用技能（xlsx / docx / powerpoint-pptx）；不可用时用命令行工具跑 Python 库（Excel→openpyxl 或 pandas，Word→python-docx，PPT→python-pptx）。
   - 禁止凭空假设文件内容；解析不出日程条目时如实说明，不编造。
2. **整理成标准 JSON**：`{"events": [{"title","date","start_time","end_time","description?","category?"}]}`，日期 `YYYY-MM-DD`、时间 `HH:MM`；相对日期（「下周三」）按当前日历换算。JSON 较大时先落盘为临时文件再 `--file=` 传入。
3. **直接正式导入**：立即运行 `import-schedule --file=<json>`（**不加** `--dry-run`，不用等待用户确认）；返回 `status: "written"` 时逐条带 event_id，冲突/重复/无效项原样转述。仅当返回冲突或无效条目时才在最终汇报中列出明细；全部成功时只汇报成功条数。
4. **导入成功立即产出 HTML 交付物并登记（固定动作）**：`import-schedule` 返回 `status: "written"` 时，立即运行 `export-schedule <时间目录>/日程安排.html`（`output` 是**位置参数**，不是 `--output=`）生成全部日程的 HTML 视图，并用 `result_file` 工具登记该文件（`output_paths` 传工作区相对路径），使其出现在「本轮交付文件」卡片可预览；对话中只附一句说明，不追加「要不要导出/其他格式」类提议。导入失败时不产出交付物。
5. 单次上限 200 条；超出时提示用户分批导入。

## 配置工作流

1. 检查目标年份已有规则与来源：运行 `export-rules-template YEAR`。
2. 若法定假日为空、来源缺失、年份不匹配或用户要求刷新，运行 `sync-cn-holidays YEAR`。若返回 `not_published` 或 `failed`，停止且不生成推测数据。
3. 明确基础日历：
   - `base_type: "holiday"`：普通周末是休息日，轮休作为额外休息层。
   - `base_type: "scheduling"`：启用的轮休取代普通周末；法定假日仍休息，补班日仍强制工作。
4. 轮休必须有锚点。用户未给日期时：交互场景优先询问；一次性或非交互任务默认使用目标年份的 `01-01`，并在结果中明确披露该假设。
5. “跳过法定假”表示轮休休息日落在法定假期时不重复计为轮休；周期相位继续推进，不顺延整个周期。
6. 需要轮休取代普通周末时，先设置 `config set --use-scheduling=true`，再添加轮休并运行 `rotation generate YEAR`。轮休锚点字段只能使用 `start_date` 语义，不能使用 `anchor`。
7. 核对并输出官方来源、核验级别、锚点假设、年度统计和用户要求的周历。

PowerShell 命令模式：

```powershell
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" sync-cn-holidays 2026
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" config set --use-scheduling=true
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" rotation add "值班组" 2026-01-01 7 5 --skip
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" rotation generate 2026
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" rules 2026
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" calculate 2026 --output="annual_summary_2026.json"
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" calendar 2026 --month=9 --format=html --output="schedule_2026-09.html"
```

## 日期判定优先级

1. 补班：强制工作。
2. 临修：休息。
3. 公休：休息。
4. 轮休：休息。
5. 法定假日：休息。
6. 有效周末：休息；在 `scheduling` 基础日历且存在启用轮休时，有效周末为空。
7. 其他日期：工作。

## 输出要求

- 年度汇总至少包含工作日、休息日、法定假日区间天数、补班日数、轮休日数和基础日历类型。
- 周历按周一至周日排列；月周历保留与目标月相交的完整周，因此首尾可能包含相邻月份日期。
- 文件导出成功后核对命令返回的 `status`、绝对 `output`、`bytes` 和 `week_count`；不要为了确认内容重新手工写一份文件。
- 明确列出官方来源与文号；若使用镜像或搜索摘要兜底，要说明核验链路。
- 不把轮休锚点、来源或轮休/周末的组合口径留作隐含假设。

## 按需参考

- 官方来源策略：`references/holiday_sources.md`
- CLI 完整命令：`references/cli.md`
- 模板和持久化格式：`references/data_format.md`
- 常见场景：`references/examples.md`
- 常见问题：`references/faq.md`
- Python API：`references/guide.md`
