# CLI 命令参考

PowerShell 优先使用自动探测 Python 且固定 UTF-8 的入口：

```powershell
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" <command> [options]
```

下列示例省略入口路径，写成 `python scripts/workday_calendar.py`；在 OpenCode/Windows 中替换为上面的 PowerShell 入口。

```bash
# 中国法定节假日同步（按年份动态查询中国政府网，不内置年度数据）
python scripts/workday_calendar.py sync-cn-holidays 2026

# 规则确认（重要！初始化后必须执行，核对配置是否正确）
python scripts/workday_calendar.py rules 2026           # 导出规则确认表

# 工作日计算
python scripts/workday_calendar.py calculate 2026       # 计算年度工日并输出 JSON
python scripts/workday_calendar.py calculate 2026 --output=annual_summary_2026.json
python scripts/workday_calendar.py calendar 2026        # 生成周历JSON
python scripts/workday_calendar.py calendar 2026 --month=9
python scripts/workday_calendar.py calendar 2026 --month=9 --format=html --output=schedule_2026-09.html
python scripts/workday_calendar.py calendar 2026 --date-from=2026-09-01 --date-to=2026-09-30
python scripts/workday_calendar.py sync 2026 2025       # 同步数据

# 轮休管理
python scripts/workday_calendar.py rotation add "A组" 2026-01-01 7 5 --skip
python scripts/workday_calendar.py rotation list
python scripts/workday_calendar.py rotation delete <id>
python scripts/workday_calendar.py rotation generate 2026

# 特殊休息管理（公休/临修）
python scripts/workday_calendar.py special add 公休 --date=2026-03-15 --reason="公司统一调休"
python scripts/workday_calendar.py special add 临修 --start-date=2026-04-10 --end-date=2026-04-12
python scripts/workday_calendar.py special list
python scripts/workday_calendar.py special delete <id>

# 排班时段规则
python scripts/workday_calendar.py sched view
python scripts/workday_calendar.py sched set 0 08:30-11:30:上午班|收银台:张三,李四 13:30-17:30:下午班

# 配置管理
python scripts/workday_calendar.py config
python scripts/workday_calendar.py config set --use-scheduling=true
python scripts/workday_calendar.py config set --auto-complete=true

# 规则模板（标准化 JSON 接口）
python scripts/workday_calendar.py export-rules-template
python scripts/workday_calendar.py import-rules '<json>'

# 日程管理
python scripts/workday_calendar.py add 2026-05-20 09:00 10:00 "晨会"
python scripts/workday_calendar.py list 2026-05-20
python scripts/workday_calendar.py free 2026-05-20 09:00 18:00
python scripts/workday_calendar.py delete <event_id>
python scripts/workday_calendar.py update <event_id> --status=completed
python scripts/workday_calendar.py schedule 7
python scripts/workday_calendar.py today

# 批量导入日程（模型解析用户上传文件后整理成标准 JSON）
# 模板格式: {"events": [{"title","date","start_time","end_time","description?","category?"}]}
# 日期 YYYY-MM-DD，时间 HH:MM；单次上限 200 条
python scripts/workday_calendar.py import-schedule --file=events.json --dry-run   # 预检不写入
python scripts/workday_calendar.py import-schedule --file=events.json             # 正式导入
python scripts/workday_calendar.py import-schedule '{"events":[...]}'             # 直接传 JSON 字符串

# HTML 导出
python scripts/workday_calendar.py export-weekly-board [year]
python scripts/workday_calendar.py export-schedule-weekly [year]
python scripts/workday_calendar.py export-schedule-table --mode=week|month --date-from=... --date-to=...

# 定时任务自动化
python scripts/workday_calendar.py auto add "晨间简报" 6 0 3
python scripts/workday_calendar.py auto list
python scripts/workday_calendar.py auto check

```

`sync-cn-holidays YEAR` 只接收年份，自动执行国务院政策文件库发现、通知原文/国务院公报解析、来源一致性检查和假期/补班数据原子写入。返回码：`0` 同步成功，`2` 官方通知尚未发布，`3` 网络、解析或来源冲突导致失败。后两种情况均不修改现有数据。

不要先把官方通知组织成临时 JSON 再调用 `import-rules`。`import-rules` 仅用于用户明确提供或审阅过的本地规则模板。

`calendar --month` 返回与目标月相交的完整周，最多只输出该月相关的 5 至 6 周，避免全年 JSON 的无效开销。

`calculate --output=PATH` 原子写入 UTF-8 JSON。`calendar` 默认输出 JSON；追加 `--format=html --output=PATH` 时，由内置周历渲染器直接生成并原子写入 HTML。HTML 模式必须给出 `--output`，不得由代理把 HTML 正文转交给通用写文件工具。输出成功后命令返回绝对路径、字节数、周数和耗时。

所有命令和嵌套子命令都支持 `-h/--help`，例如：

```powershell
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" calendar --help
& "<SKILL_ROOT>\scripts\run_workday_calendar.ps1" rotation add --help
```

`base_type=scheduling` 表示启用的轮休取代普通周末；法定假日仍休息，补班仍强制工作。官方节假日由同步命令维护，轮休和其他本地规则通过各自命令维护，彼此不覆盖。
