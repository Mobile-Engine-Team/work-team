# DeepTrading Agent Team 财经分析专家团

A 股深度投研专家团。行为与产物契约见本包 `agents` / `skills` / `scripts`。

## 类型

Team 型（两层结构：团长 → 9 个 L2 团员，无 L3 中间层；含独立交易员）。

## 标准流程（权威）

入口确认 → 四大分析师**并行**（各自带研究循环：生成查询 → 检索质控（AkShare 优先）→ 覆盖度自检，最多 2 轮且**仅致命缺口补搜**）→ **研究经理** → **交易员（独立）** → 七章总报告 → 引用后处理 → 可视化 HTML + PDF。

另有**单维度直调路由**（Workflow 2）：用户只看单一维度且未要求投资决策时直调单个分析师交付，可随时升级回完整链。

工作区：`tmp/trading-workspace/<run-id>/`（`00-input.json` … `40-report.html` / `45-report.pdf` / `50-stats.json`）。

**加速（不伤深度）**：数齐少 fetch、硬门槛达标即写报告、`99-url-cache`、团长 bash 轻核验、产物复用。详见 `AGENTS.md`「性能纪律」。

## 角色

| Agent ID | 说明 |
|---|---|
| deeptrading-mw | 团长编排 |
| trading-intake | 标的识别 |
| market/social/news/trading-fundamentals-analyst | 四分析师（自带研究循环） |
| trading-research-manager | 投资建议 |
| trading-trader | 交易方案（独立） |
| trading-report-overview | 七章报告 |
| trading-visual-report | 可视化 JSON |

## 包结构

- `expert.json`：专家团展示与路由
- `.opencode/agents/*.md`：角色完整契约 + frontmatter
- `.opencode/skills/`：playbook 摘要（trading-visual-report 技能含 35 JSON 结构契约唯一权威定义）
- `.opencode/scripts|templates|mcp/`：本包工具链与可选数据源
- `avatars/`：展示资源

## 注意

- 研究经理与交易员**不要合并**。
- 核心链路默认 mobilework_search/webfetch 即可跑通；AkShare MCP 为可选加速，缺省自动降级。
- PDF 导出失败不阻塞交付（自动降级 WARN，只交付 HTML/markdown）。
