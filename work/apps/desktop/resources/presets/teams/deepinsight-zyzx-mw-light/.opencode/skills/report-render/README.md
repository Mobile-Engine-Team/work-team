# report-render：markdown 报告一键渲染（HTML / PDF / ECharts 图表）

输入一份 markdown 报告，产出带图表、带参考文献的正式 HTML 和 A4 PDF。

采用**两段式架构**，把「大模型会出错的」和「必须确定性的」分开：

- **LLM 段**：照 `references/viz-contract.md` 契约读报告、设计图表与组件结构，产出 `<报告名>.visual.json`（章节骨架 + 正文占位符 + 图表扁平数据）。模型只做选题和数据，不写任何渲染配置。
- **脚本段**（毫秒级、确定性）：正文占位符自动回填、图表逐张校验并组装 ECharts option、渲染 HTML、无头浏览器导出 PDF。坏图表丢弃并报原因，渲染永不中断。

## 目录结构

```
├── SKILL.md                      # 代理（LLM）执行全链的流程指令
├── references/
│   └── viz-contract.md           # 可视化契约：visual JSON 的唯一结构定义
├── scripts/
│   ├── render-report.mjs         # 渲染引擎：markdown → HTML
│   └── export-report-pdf.mjs     # PDF 导出入口
├── templates/
│   ├── report.html.tpl           # HTML 模板（fallback 容错 / SVG 打印渲染 / 引用锚链）
│   └── report-print.css          # A4 打印样式（封面、分页、引用独立成页）
├── chart-builder/                # 内嵌依赖：图表校验 + 确定性 ECharts option 组装
└── report-pdf/                   # 内嵌依赖：CDP 无头浏览器 PDF 导出器
```

## 输入 / 输出

**输入**（都在报告 markdown 同目录）：

| 文件 | 必需 | 来源 |
|---|---|---|
| `报告.md` | 是 | 报告正文（含 `#` 标题、`##` 章、可选 `###` 节、表格、`[N]` 引用标记、文末参考文献） |
| `报告.visual.json` | 否 | LLM 按 `references/viz-contract.md` 生成；**没有它自动降级为纯文本模式（无图表）** |

**输出**（自动写到 markdown 同目录）：

| 文件 | 说明 |
|---|---|
| `报告.html` | 正式报告页：正文回填 + ECharts 图表 + 数据卡片 + 文末参考文献（`[N]` 可点击跳转） |
| `报告.pdf` | A4 打印版：图表矢量渲染、中文字体注入校验、引用独立成页 |

## 使用方式

### 方式一：纯终端（快速，无图表）

```bash
node scripts/render-report.mjs 报告.md
node scripts/export-report-pdf.mjs 报告.html
```

适合把任意 md 快速转成带报告样式的 PDF。没有 visual JSON 时自动切章排版，表格与参考文献照常渲染。

### 方式二：代理全链（含图表，推荐）

在任意 LLM 代理会话（如 opencode）中说：

> 用 report-render 技能把 `E:\xxx\报告.md` 渲染成带图表的 HTML 和 PDF

代理流程：加载本技能 → 读报告 → 按契约生成 `报告.visual.json` → 跑渲染脚本 → 跑导出脚本 → 回报路径与日志摘要（`正文回填 N 个占位符 / 图表校验 N/M 张通过 / 参考文献 N 条`）。

把整个目录放进 opencode 的 `.opencode/skills/<技能名>/` 即可作为技能被发现（脚本内已兼容两种目录布局的依赖寻径）。

## 零配置：自动行为清单

| 项目 | 自动规则 |
|---|---|
| 章号识别 | 中文序号（`## 一、`…`## 十、`）、数字（`## 1、`）、无编号 H2 按文档顺序，三种混存亦可 |
| 切块粒度 | 有 `###` 子节按子节；无子节按段落；占位符多于子节数时自动降为段落粒度顺序填充 |
| 正文安全 | 段落数多于占位符时并入最后一个；失配只警告不失败，正文与 `[N]` 标记永不丢失 |
| 表格 | markdown 表格段从正文剥离（契约要求转 table block，不转即丢内容并有警告） |
| 参考文献 | 兼容「参考文献 / 引用来源」两种标题 × `N.` / `[N]` 两种编号 × 链接 / 《内部材料》/ 裸 URL 三种条目 |
| 图表校验 | 非法图表数据（数字/长度/饼图占比/K线 OHLC 一致性等）整块丢弃并报出原因 |
| 降级 | 无 visual JSON → 纯文本模式；`report.sections` 或顶层 `sections` 两种 JSON 根结构都认 |

## 固定样式的调整点（当前无 config 文件，改这些位置）

| 想改什么 | 改哪里 |
|---|---|
| 图表色板 | `chart-builder/scripts/build-charts.mjs` 顶部 `DEFAULT_PALETTE` |
| 支持的图表类型 | 同文件 `CHART_TYPES`（bar/line/pie/scatter/radar/gauge/candlestick） |
| 页面/打印样式 | `templates/report.html.tpl`、`templates/report-print.css` |
| 组件数量策略、契约细节 | `references/viz-contract.md` |
| 团队差异（品牌色、专属规则） | 调用方代理的说明里写几行差异，引擎默认值兜底 |

## 环境要求

- Node.js 18+（纯标准库，无需 npm install）
- Chrome / Edge / Chromium（仅 PDF 导出需要；可用 `CHROME_PATH` 环境变量指定路径）
- 图表渲染依赖 ECharts CDN（jsdelivr），需联网；离线场景可把模板里的 CDN `<script>` 换成本地文件

## 图表类型速查（chart data 契约，详见 viz-contract.md）

| type | 数据形状 | 硬性校验 |
|---|---|---|
| bar / line | `categories + series[].values` | 类目 ≥3，长度对齐 |
| pie | `categories=扇区名 + 单 series` | 值 >0；unit 为 % 时合计=100±0.5 |
| scatter | `series[].values = [x,y] 数对` | ≥2 对 |
| radar | `categories=维度 + series[].values` | 维度 ≥3，长度对齐，series ≤6 |
| gauge | 单 series 单值 + 可选 `max` | — |
| candlestick | `series[0]=K线 [o,c,l,h]`，其余均线（可 null） | 交易日 ≥5，high/low 与 open/close 自洽 |
