# workday-calendar 版本改动记录

> 自 v2.5.0（2026-09-22）起以本文件为准记录每个版本改动；v2.4.1 及更早
> 历史自 `references/changelog.md` 迁移汇总。当前源 = client repo
> `apps/desktop/resources/presets/skills/workday-calendar/`（deploy 副本
> `C:\Users\ROG\.mobilework\skills\workday-calendar\` 同步落后时以本目录为准）。

## 2.6.0 — 2026-11-03（文件上传导入日程）

- **新增 `import-schedule` 批量导入命令**：`--file=<json>` 或直接传 JSON
  字符串，`--dry-run` 只预检不写入。模型用客户端内置工具解析用户上传的
  日程表/会议通知（文本类直接读取；Office 二进制走 xlsx/docx 等专用技能
  或 Python 库），整理成 `{"events":[...]}` 标准 JSON 后批量导入。逐条
  校验（格式无效隔离跳过）、查重（同日期+同时间+同标题跳过）、冲突检测
  （时间重叠跳过并注明与哪条冲突），批量内互相冲突只保留首条；返回
  `written/conflicts/duplicates/invalid` 机读汇总；写入前自动 .bat 备份；
  单次上限 200 条。不在技能内内嵌文件解析依赖。
- **导入成功立即产出 HTML 交付物并登记**：`import-schedule` 返回
  `status: "written"` 后，工作流固定追加 `export-schedule <产物目录>/日程安排.html`
  （output 为位置参数）并用引擎 `result_file` 工具登记，使其出现在
  「本轮交付文件」卡片；「完成即收口」规则为此登记动作设显式例外。
- **文件导入全程自动（Hard）**：解析 → 直接正式导入（不加 `--dry-run`）
  → HTML 交付 → 一并汇报，任何中间步骤不停下征询确认；`--dry-run` 仅
  保留给人工排查演练。
- **纯导入不触发假日同步**：`sync-cn-holidays` 触发条件中的「事件写入」
  收窄为「周历/排班/工日统计/排班表生成」；`import-schedule` 冲突检测
  只核对已写入日程的时间重叠，与法定假日无关，假日库为空的纯导入任务
  不再先行同步（此前每次导入都会多跑一轮中国政府网查询+解析+写入）。
- **SKILL.md**：description 追加文件导入触发词（日程表、会议通知等）；
  新增「文件导入日程工作流」节（解析→直接导入→HTML 交付）；交互规则
  新增「未附文件时主动引导一次上传」与「import-schedule written
  回执同样算写入」；版本 2.5.0 → 2.6.0。
- **references**：`cli.md` 补命令示例；`faq.md` 补文件导入与 import-rules
  区别两条。
- **测试**：新增批量导入用例（正常/查重/冲突/无效/dry-run/上限/CLI）；
  修正 `test_cli_version_reports_security_patch` 沿用 v2.5.0 未更新的
  过期断言（2.4.1 → 随 VERSION 联动）。

## 2.5.0 — 2026-09-22（S 批：responsibility-split 技能侧 S1/S2 + S7/S8 日历部分）

> 依据《Skill／应用提供方与客户端责任划分》（2026-09-22）S1（日程规划
> 触发年度初始化/全年统计/整月导出）与 S2（追问过多、完成后问继续）。

### S1 操作分支收敛
- **SKILL.md 执行原则**：新增「按操作类型只走必要分支」——纯日期事实查询
  （周几/是否工作日）本地规则能答直接答，不触发假日同步、不跑年度计算；
  周计划/周历整理只跑 `rules YEAR` + 所需范围 `calendar`；**仅用户明确
  要求年度工日汇总时才 `calculate YEAR`**（原「导入后必须 rules 核对再
  calculate YEAR」强制全年统计，是周计划触发年度初始化的根源）。
- **假日同步触发条件收紧**：由「新年份/假日为空即 sync」改为「任务确需
  日历计算（周历/排班/工日统计/事件写入）**且**假日为空/来源不明/年份
  不匹配」才 `sync-cn-holidays`。
- **examples.md 示例重排**：场景 1 改为「单周工作计划整理（最短链，不跑
  年度计算）」、新增场景 2「查工作日事实直接答」；原「查工作日→
  calculate_total_workdays 全年调用」从首位撤下，场景 10 年度汇总标注
  「仅用户明确要求时才跑 calculate」。

### S2 交互规则（SKILL.md 新增「交互规则（Hard）」节）
- 已确定事项（年份/范围/格式/模板）不重复问。
- 假日冲突**先标注后问**，必须改期时才集中一次问完，禁止连环追问。
- 完成即收口：不追加「要不要可打印版/其他格式」提议；未要求文件不生成
  文件；可选格式走缺省（年度 JSON/周历 HTML），不因格式确认阻塞整理。

### S7/S8 日历部分
- **整理 ≠ 写入**：周计划整理输出是计划；只有 `add` 返回真实回执
  （event_id）才算写入，禁止宣称「已添加/已更新日程」。
- **恢复查重**：中断恢复重跑事件写入前先 `list` 对账去重，禁止重复创建。

### 版本号
- SKILL.md metadata 与 `scripts/workday_calendar.py` VERSION 同步升至
  2.5.0。

## 2.4.1 (2026-09-02)

### Fixed
- 对周历、个人日程和排班表 HTML 中的日程、班次、岗位与人员字段统一执行上下文转义，并限制动态颜色值，阻止持久化 HTML/CSS 注入。
- 内联 JSON 统一转义 HTML 解析敏感字符与 JavaScript 行分隔符，阻止任意大小写 `</script>` 提前闭合脚本块。

## 2.4.0 (2026-08-18)

### Added
- 真实 `argparse` 子命令解析、嵌套帮助和 `--version`。
- `calculate --output=PATH` 年度汇总 JSON 原子导出。
- `calendar --format=html --output=PATH` 单月或日期范围排班周历原子导出。
- PowerShell 包装器 ASCII/旧版 Windows PowerShell 兼容回归测试。

### Fixed
- 修复无 BOM UTF-8 包装器在 Windows PowerShell 5.1 中文代码页下出现字符串终止符和缺少 `}` 的解析错误。
- 修复 `calendar --help` 被当作年份并触发 `ValueError`。
- 避免代理手工拼 HTML 后反复触发参数层安全拦截。

## 2.3.0 (2026-08-18)

### Added
- `sync-cn-holidays YEAR`：按年份调用国务院政策文件库，动态发现通知原文与国务院公报。
- 单日假期、跨月区间以及中秋/国庆合并安排解析。
- 官方正文一致性校验和假期/补班双文件原子写入。
- 安全合规拦截熔断规则，禁止换工具、拆分或编码后重复写入。

### Changed
- 官方节假日不再由模型拼接临时 JSON；同步只接收年份，不内置年度数据包。
- 官方同步与轮休、本地规则分开维护，互不覆盖。

## 2.2.0 (2026-06-22)

### Added
- B 层排班时段规则系统（WorkSlot 15 分钟粒度）、岗位+多人多岗多赋值、排班时段条、排班表导出（周/月/日期范围）、日程自动状态流转、平台无关自动化定时配置（auto CLI）。

### Changed
- 周末色统一绿色；日类型简化（绿=休息/红=补班/白=工作）；get_day_type() 重构；config.json 缺字段自动补默认值。

### Fixed
- load_config() 字段自动合并、auto_update_event_statuses() missed→completed 重评、时段颜色映射、weekend_config 周日映射、弹出框染色等 5 项。

## 2.1.0 (2026-06-22)

### Added
- 基础周 HTML 导出与配置中心、岗位+人员多赋值、排班表导出、定时任务自动化、过期日程自动打标、排班时段条、配置中心 Web 界面。

### Fixed
- update_schedule_event() 冲突检测、export_rules_table() 硬编码 52 周、节假日落周末重复扣除、周末规则转换、scheduling_rules.json 清空回退。

## 1.6.5 (2026-05-31)
- data_dir 格式修正（恢复 ../ 相对路径）。

## 1.6.4 (2026-05-31)
- audit --fix 自动修正（meta_field_sync）。

## 1.6.3 (2026-05-31)
- H1 位置修复（移至 frontmatter 后首行）。

## 1.6.2 (2026-05-31)
- R-04 description 删版本号；R-10 changelog 版本号去 v 前缀。

## 1.6.1 (2026-05-30)
- audit --fix 自动修正。

## 1.6.0 (2026-05-30)
- R-12 数据目录路径合规（DEFAULT_DATA_DIR_RAW 审计锚点 + _data_dir_abs）；_meta.json 补 data_dir；get_skill_data_dir() 改静态路径。

## 1.5.0 (2026-05-27)
- skill-standardization 结构规范化；R-11 产出物路径合规；R-12 数据目录统一；frontmatter 补 trigger/trigger_negative。

## 1.4.0 (2026-05-27)
- skill-standardization 结构规范化（scripts/、references/ 归位）。

## 1.3.0 (2026-05-27)
- 新增国家法定假日区间管理、年度工作日计算、周历生成、日程管理。
