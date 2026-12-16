---
name: zhengqi-visit-intel
version: 1.0.1
description: 政企拜访智囊团——产出可溯源的谈参高拜报告（Markdown/HTML/PDF）。
permissions:
  read: 内部研究员读取 CRM/门户导出；公开研究员不接触内部路径
  edit: 各子 Agent 写入编号 workspace
  mobilework_search: 仅 public-web-researcher；其他角色禁止搜索
  webfetch: 仅 public-web-researcher；主理人禁止 webfetch
  bash: 主理人仅允许 zhengqi-report-toolkit 脚本白名单
skills:
  - path: .opencode/skills/zhengqi-report-toolkit/SKILL.md
    role: 报告后处理工具链
security:
  input_gate: sensitive-check-officer
  isolation: 全部子 Agent 硬权限 frontmatter
---

# 政企拜访智囊团 Skills 声明

报告工具链位于 `.opencode/skills/zhengqi-report-toolkit/`，工作区契约见 `references/workspace-contract.md`。

## 功能范围

输入安全检查 ∥ 内部情报（同轮并行派发，产物登记序不变：先 01-sensitive 后 04-internal-findings）→ 研究规划 → 公开研究 → 融合 → 反思 → 大纲 → 写作 → 证据核验 → 可视化 → 确定性渲染/PDF。

## 安全控制

- 公开联网与内部 CRM 数据硬隔离
- 主理人不得 webfetch；脚本路径校验防目录穿越
- HTML 图表禁止 eval
