---
name: deeptrading-agent-team-trading-visual-report
description: trading-visual-report playbook 与 35 JSON 结构契约（唯一权威定义）。
metadata:
  version: 2.1.0
---

# trading-visual-report

→ `35-visual-report.json`（结构契约见下，**唯一权威定义**）。

详细步骤见本包 `.opencode/agents/trading-visual-report.md` 中的完整契约。

# 35 可视化 JSON 契约（唯一权威定义）

> 本文件是 `35-visual-report.json` 结构、block 类型、约束与数量下限的**唯一权威定义**。agent md 与团长派单词**不复制**这些结构细节（防 schema 漂移）；团长派单时刻意**不传**图表结构描述。

## 顶层结构

```json
{
  "title": "<公司简称>（<代码>）深度研究与投资决策报告",
  "subtitle": "5-15字概括核心判断",
  "hero_stats": [
    {"label": "最新收盘价", "value": "1698.00"},
    {"label": "PE(TTM)", "value": "25.6x"},
    {"label": "毛利率", "value": "91.5%"},
    {"label": "ROE", "value": "32%"}
  ],
  "sections": [
    {
      "id": "section_4",
      "level": 2,
      "heading": "四、技术面与市场表现",
      "blocks": [
        {"type": "stat_grid", "title": "关键技术指标", "items": [
          {"label": "RSI(14)", "value": "42", "tone": "neutral", "caption": "中性偏弱"}
        ]},
        {"type": "chart", "chart": {
          "id": "chart_price_trend",
          "title": "近60日收盘价走势",
          "type": "line",
          "description": "1-2 句解读",
          "option": { "tooltip": {"trigger": "axis"}, "xAxis": {"type": "category", "data": []}, "yAxis": {"type": "value"}, "series": [{"type": "line", "data": []}] }
        }},
        {"type": "markdown", "content": "__CH四_1__"}
      ]
    }
  ]
}
```

## 固定七章结构（硬性）

`sections` **必须恰好 7 个**，标题与顺序必须与总报告七章完全一致：

| id | heading |
|----|---------|
| `section_1` | 一、公司概况 |
| `section_2` | 二、行业与主营业务 |
| `section_3` | 三、财务状况要点 |
| `section_4` | 四、技术面与市场表现 |
| `section_5` | 五、新闻与舆情 |
| `section_6` | 六、主要风险 |
| `section_7` | 七、结论与提示（须含非投资建议免责声明） |

**不要**输出"引用来源"章节（编排代理统一处理）。

## 正文占位符（核心，防输出超长截断）

markdown block 的 `content` 字段**只放占位符，绝不放正文原文**（填充脚本自动替换为 30 章节正文）：
- 第一章第 M 个 `###` 子节：`__CH一_{M}__` … 第七章第 M 个：`__CH七_{M}__`（汉字序数与总报告章节前缀一致）
- 每章 blocks 按"可视化 block 在前、markdown 正文 block 在后"排列

## block 类型（仅这 11 种）

| type | 用途 | 关键字段 |
|------|------|----------|
| `markdown` | 普通段落（**只放占位符**） | `content` |
| `chart` | **ECharts 图表，最重要** | `chart: {id, title, type, description, option}` |
| `stat_grid` | 关键数字卡片网格（2-6 个） | `items: [{label, value, tone, caption}]` |
| `callout` | 重点提示框 | `tone, title, content` |
| `table` | 数据对比表 | `title, columns: [...], rows: [[...]]` |
| `quote_card` | 引用/观点卡 | `content, source, tone` |
| `timeline` | 时间线/里程碑 | `items: [{label, content, tone}]` |
| `chip_list` | 关键词标签云 | `items: [str]` |
| `progress_bar` | 百分比/评分条 | `items: [{label, value, max, tone, suffix}]` |
| `mini_kpi_row` | 紧凑 KPI 行 | `items: [{label, value, trend, tone}]` |
| `divider` | 视觉分隔 | `label`（可选） |

## chart block 约束

- `id`：唯一（`chart_<语义名>`）；`type`：`bar | line | pie | scatter | radar | gauge`
- `option` 是 ECharts option 对象，**纯数据，无 JS 函数**
- ✅ 可用：`title / tooltip / legend / xAxis / yAxis / series / dataset / color / grid / radar / angleAxis / radiusAxis / visualMap`
- ✅ `formatter` 仅 ECharts **字符串模板**（`"{b}: {c}%"`），禁止函数字符串
- ❌ 严禁：JS 变量引用、反引号、`new echarts.graphic` 等需运行时上下文的代码
- `series` 每个对象必须有 `type`；必须含 `tooltip`；坐标轴图设 `grid.containLabel: true`

**图表类型选择**：对比 3-8 个实体单一指标→`bar`；随时间变化→`line`；占比构成→`pie`（<4% 合并"其他"）；5-8 维能力→`radar`；评分/达成率→`gauge`/`progress_bar`。

**图表数据来源优先级**：markdown 原文表格 → 正文数字密集段 → `.meta.json` 结构化数据。

## tone 取值（严格 5 种）

`neutral`（灰）/ `info`（蓝）/ `positive`（绿）/ `warning`（橙）/ `negative`（红）。风险类 warning/negative，机会类 positive/info。

## 信息密度硬性下限（违反即失败）

- 整份输出**至少** **18 个非 markdown 类型 block**；其中 **`chart` ≥ 5**、**`table` ≥ 5**、**`stat_grid` ≥ 3**、**`callout` ≥ 3**
- `chart` 至少 2 种不同图表类型
- 强制提炼：原文所有 `|...|` 表格→`table` block；≥3 实体可量化对比→`chart`；段落 ≥3 个独立数字→`stat_grid`/`chart`；明确建议→`callout`（第七章必须有"明确投资建议"callout，tone 用 positive/info）；显式时间线→`timeline`
- `hero_stats` 5-6 个最核心数据点（label 8-15 字 + value）

## 输出前自检（8 条）

1. `chart` ≥5 个、≥2 种类型？
2. markdown block 的 content 全部是占位符（`__CH..`）？
3. 非 markdown block ≥18？（硬性下限）
4. table / stat_grid / callout 覆盖报告关键数据点？
5. `hero_stats` 5-6 个？
6. 七章 section 齐全且顺序正确？
7. 第七章有"明确投资建议"callout？
8. JSON 以 `{` 开头、`}` 结尾，无代码块包裹、无注释、无尾随逗号？

## 配色规范

蓝 `#3b82f6`、灰 `#94a3b8`、绿 `#10b981`、红 `#ef4444`、橙 `#f59e0b`；对比类柱状图标的公司用蓝、行业/竞品用灰；正负用红绿（A 股惯例红涨绿跌，整份一致即可）。
