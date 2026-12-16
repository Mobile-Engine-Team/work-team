---
name: deeptrading-agent-team
version: 2.1.0
description: A 股深度投研专家团——四分析师并行（自带研究循环）、研究经理、交易员、七章报告、可视化 HTML+PDF。
permissions:
  read: 读取 workspace 与公开行情/新闻
  edit: 各 Agent 写入 tmp/trading-workspace
  webfetch: 仅 intake 与四分析师（团长 deny）
  bash: 团长交付链走 node 脚本（assemble-parts 组装 JSON、publish 一键发布 HTML+PDF）；powershell/pwsh/sh 仅限非交付链核验；报告 HTML 生成后用 result_file 登记交付物
skills:
  - path: .opencode/skills/deeptrading-agent-team-common/SKILL.md
    role: 全员通用规范（含分析师研究循环单一权威源）
  - path: .opencode/skills/deeptrading-agent-team-trading-visual-report/SKILL.md
    role: 35 JSON 结构契约唯一权威定义
security:
  input_gate: trading-intake 同轮安全扫描
  chart_render: report.html.tpl 禁止 eval；ECharts 强制 SVG renderer
---

# DeepTrading 财经分析专家团 Skills 声明

技能分包位于 `.opencode/skills/deeptrading-agent-team-*/SKILL.md`，编排以 `deeptrading-mw` Agent 为准。

## 功能范围

标的确认 → 四分析师并行（各自带研究循环：生成查询 → 检索质控 → 覆盖度自检）→ 研究经理 → 交易员 → 七章总报告 → HTML 可视化 + PDF。

## 安全控制

- intake 内置安全扫描，不增加额外调度
- 团长交付链限定 node 脚本单命令（publish.mjs，PDF 由包内 export-report-pdf.mjs 自包含导出）；禁止 webfetch、禁止联网下载依赖库
- 图表 formatter 仅字符串模板；博查 query 长度上限 2000
- PDF 导出失败自动降级 WARN，不阻塞 HTML/markdown 交付
