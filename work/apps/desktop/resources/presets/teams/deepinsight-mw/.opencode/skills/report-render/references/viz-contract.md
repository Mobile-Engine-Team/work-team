# 可视化契约（viz-contract）

执行代理（或其子代理）在渲染前完成本契约：读取 markdown 报告，产出 `<basename>.visual.json`（与 md 同目录同名），随后调用渲染脚本。本契约是唯一的结构定义——不要发明别的字段或结构。

## 输入 / 输出

- 输入：markdown 报告路径（正文含 `# 标题`、`## 章`、可选 `### 节`、表格、`[N]` 引用标记；文末可能有「参考文献」或「引用来源」章节，渲染脚本会自动剥离，不要搬运）
- 输出：`<basename>.visual.json`——**纯 JSON**，第一字符 `{`、最后字符 `}`，无代码块包裹、无注释、无尾逗号

## JSON 结构

```json
{
  "title": "报告主标题（取 md 的 # 标题）",
  "subtitle": "5-15 字核心判断",
  "hero_stats": [
    { "label": "最新收盘价", "value": "1698.00" }
  ],
  "sections": [
    {
      "id": "ch1",
      "level": 2,
      "heading": "一、章节标题（与 md 的 ## 标题一致）",
      "blocks": [
        { "type": "markdown", "content": "__CH1_1__" },
        { "type": "chart", "chart": { "id": "chart_1", "title": "...", "type": "bar", "description": "...", "data": { "unit": "亿元", "categories": [...], "series": [{"name": "...", "values": [...]}] } } },
        { "type": "stat_grid", "title": "关键数据", "items": [{ "label": "指标", "value": "值", "tone": "info", "caption": "注释" }] },
        { "type": "table", "title": "...", "columns": [...], "rows": [[...]] },
        { "type": "markdown", "content": "__CH1_2__" }
      ]
    }
  ]
}
```

## 正文占位符（核心：零抄写，防截断）

markdown block 的 content **绝不放正文原文**，只放占位符：

- `__ABSTRACT__`——「摘要」章（标题带不带编号都认，如「## 摘要」「## 00 摘要」）
- `__CH{N}_{M}__`——第 N 章第 M 块。N 按章标题序号去前导零（「三、」「3、」「03」均即 3）；M 从 1 递增：有 `### ` 子节时按子节顺序，无子节时按段落顺序
- 未编号的引导性 H2（如引言）不需要占位符
- 渲染脚本自动回填，段落数多于占位符时并入最后一个——正文与 `[N]` 引用标记永不丢失
- **报告里的 markdown 表格必须全部转 table block**（原值原顺序，表内 `[N]` 保留在 rows 中）——脚本回填时会剥离正文中的表格段，不转即丢内容

## block 类型（9 种）

`markdown`（占位符）、`chart`、`stat_grid`（2-6 个）、`callout`（tone/title/content）、`table`（columns/rows）、`quote_card`（content/source/tone）、`timeline`（items: label/content/tone）、`chip_list`（items: str）、`divider`（label 可选）。

tone 取值：`neutral` / `info` / `positive` / `warning` / `negative`。

## chart data 契约（渲染脚本逐条校验，不合格的图表会被整块丢弃并在日志报出）

`chart.data` 只放扁平数据，**不写 ECharts option、不写颜色**（样式与色板由渲染管线固定）：

- 通用：`values` 必须全部是 JSON 数字（字符串/null/NaN 均不合格）；一张图一个 `unit`，不同单位不得混入；`id` 全文唯一
- `bar` / `line`：`categories` 至少 3 项；每个 `series.values` 长度必须等于 `categories` 长度
- `pie`：只允许 1 个 series；`categories` 是扇区名；数值全部大于 0；`unit` 为 `%` 时合计必须等于 100（±0.5）
- `scatter`：`series[].values` 为 `[x, y]` 数对（每对两个数字），至少 2 对；可选 `x_name` 标注横轴含义
- `radar`：`categories`（维度名）至少 3 项；每个 `series.values` 长度等于维度数；series 最多 6 个
- `gauge`：恰好 1 个 series、1 个数值；默认上限 100，非百分制用 `data.max` 覆盖
- `candlestick`：`categories`（交易日）至少 5 项；`series[0]` 是 K 线，`values` 为 `[open, close, low, high]` 数组（high ≥ max(open,close)、low ≤ min(open,close)）；其余 series 是均线（最多 4 条），数值或 null（数据不足的均线点）

## 数量与质量策略

- 图表数量由报告中真实、可比且具有独立分析价值的数据决定，不设固定上限或最低配额；有条件时尽可能多地覆盖不同数据关系，证据不足则宁缺毋滥，不为凑数编造或换算口径
- 数值必须取自报告原值；饼图占比必须是来源明确的真实占比
- 组件是正文的补充，放在所支撑的正文占位符之后，不得替代正文
- 报告所有 H2/H3 章节都要进 sections，不能丢章节

## 输出前自检（必做）

1. JSON 可解析：第一字符 `{`、最后 `}`、字符串正确转义、无尾逗号
2. markdown block 全部是占位符（`__CH{N}_{M}__` / `__ABSTRACT__`），无正文原文混入
3. 每个非 markdown block 有明确归属章节；所有 markdown 表格已转 table block
4. 每个 chart data 逐条对照上述契约（数字、长度对齐、饼图合计）
5. 数值与报告原文逐字一致，`[N]` 标记在 table rows 中保留

## 完成后

1. 用 write 工具把 JSON 写入 `<md 同目录>/<basename>.visual.json`
2. 用 bash 执行渲染与导出（`<BASE>` 为本技能目录）：
   ```bash
   node <BASE>/scripts/render-report.mjs <md 路径>
   node <BASE>/scripts/export-report-pdf.mjs <md 同目录>/<basename>.html
   ```
3. 渲染日志出现图表丢弃或未覆盖警告时，修正对应图表数据后重跑（正文块无需重做）
4. 在最终回答回报：HTML/PDF 路径 +「正文回填 / 图表校验 N/M / 参考文献」日志摘要
