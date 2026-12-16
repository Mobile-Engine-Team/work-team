# FAQ — workday-calendar 常见问题

> 本文件以渐进式加载方式提供，详见 `references/faq.md`

Q: 什么时候用工作日计算，什么时候用日程管理？
A: 工作日计算用于查询某年/某月有多少个工作日、是否为假日等；日程管理用于管理个人日程事件（会议、任务等）。两者互不干扰，可以同时使用。

Q: 数据文件存储在哪里？会不会丢失？
A: 所有数据存储在 `skills/.standardization/workday-calendar/data/` 目录下（`holiday_intervals.json`、`compensatory_days.json`、`schedule_events.json` 等）。每次添加日程前系统自动创建 .bat 容灾备份，最多保留 9 个，可一键回滚。

Q: 如何导入新的法定假日数据？
A: 运行 `sync-cn-holidays <year>`。命令会从国务院政策文件库动态发现通知，解析中国政府网原文和国务院公报并原子保存；不要让模型手工组织官方来源 JSON。完成后执行 `rules <year>` 核对。

Q: 周历和日程有什么区别？
A: 周历（calendar）是按周展示的年度工作日/假日视图，用于查看某周有哪些工作日；日程（schedule）是具体日期上的事件安排，两者属于不同维度，可配合使用。

Q: 为什么计算的工作日数和官方不一致？
A: 请先执行 `python scripts/workday_calendar.py rules <year>` 查看规则确认表，核对假日区间和补班日是否正确配置。配置错误是计算结果偏差的最常见原因。

Q: add_schedule_event() 返回"冲突"怎么办？
A: 该时间段已有日程。先用 `list <date>` 查看现有日程，调整起止时间避开冲突。更新日程时也会重新检测冲突，冲突则自动还原。

Q: 导入规则模板时报 JSON 解析错误？
A: 检查模板 JSON 是否符合 `export_rules_template` 格式（version/year/base_type/rules 字段）。可先用 `export-rules-template` 导出正确格式作为对照。

Q: 用户上传的 Excel/Word 日程表怎么变成日程？
A: 模型先用内置工具解析文件（Office 二进制走 xlsx/docx 等专用技能或 Python 库），把解析结果整理成 `{"events":[...]}` 标准 JSON，直接运行 `import-schedule --file=<json>` 正式导入（全程自动，不加 `--dry-run`、不等用户确认），成功后立即 `export-schedule` 产出 HTML 并用 `result_file` 工具登记为交付物。导入时逐条校验：无效行、与现有日程重复（同日期+同时间+同标题）、时间冲突的行分别跳过并在返回汇总中列出，只有有效行写入。`--dry-run` 仍可用于人工排查或演练。

Q: import-schedule 与 import-rules 有什么区别？
A: `import-schedule` 导入个人日程事件（会议、任务），来源是模型解析用户上传文件后的整理结果；`import-rules` 导入法定假日/补班/轮休等年度规则模板，仅限用户明确提供的模板。两者互不覆盖，不要混用。

Q: HTML 导出后页面空白/乱码？
A: 确保使用 UTF-8 编码保存 .html 文件。用浏览器打开时若显示乱码，在浏览器菜单中手动选择 UTF-8 编码。

Q: 轮休和普通周末是什么关系？
A: `base_type=holiday` 时普通周末保留，轮休是额外休息；`base_type=scheduling` 且存在启用轮休时，轮休取代普通周末。两种模式都保留法定假日，补班日都强制工作。

Q: 用户没给轮休起始日期怎么办？
A: 交互场景优先询问；一次性或非交互任务默认使用目标年份的 1 月 1 日，并在最终结果中明确披露，不能从示例里猜一个日期。

Q: Windows 中 `python` 没输出或中文乱码怎么办？
A: 使用 `scripts/run_workday_calendar.ps1`。它会排除 WindowsApps 的 Python 占位程序，继续查找可用 Python 3，并设置 UTF-8。
