---
name: deepinsight-mw
version: 1.2.0
description: 证据驱动的深度研究专家团（三档量级合一）：dispatcher 每次弹窗选择 light / medium / high 后内联执行所选档位编排契约，交付可追溯 Markdown/HTML/PDF 深度研究报告。
permissions:
  read: 读取用户材料与研究 workspace
  write/edit: 各档 worker 用可用的文件写入工具自行落盘产物（light 为 .commit-* 原子提交；medium/high 为 subagent_write 直写）；三档 viz agent 写入视觉方案与渲染产物
  bash: dispatcher（内联编排）允许三档 .opencode/scripts/<tier>/ 脚本白名单与 report-render 渲染导出脚本的并集；viz agent 仅允许技能渲染脚本；其余 worker 一律 deny bash
  search: 三档统一使用宿主 mobilework_search——仅各档 web-researcher（light 另含 dl-intent-analyst 最多 2 条消歧）可调用，其余一律 deny
  skill: 三档 viz agent（dl-viz/dm-viz/dh-viz）加载 report-render
  subagent: dispatcher 仅允许三组档位 worker 前缀 dl-* / dm-* / dh-*（弹窗选中哪个档位就只派发哪组，跨档由各档状态机硬拒绝）；三个档位编排契约（deepinsight-light/medium/high，隐藏 subagent）保留为宿主可直派的备用入口，各自仅允许本档 worker 前缀
skills:
  - path: AGENTS.md
    role: 运行时编排说明（dispatcher 层 + 三档总览）
  - path: .opencode/skills/deepinsight-light-common/SKILL.md
    role: 轻量档团内通用规范（DAG 总闸、搜索与证据边界）
  - path: .opencode/skills/deepinsight-light-report-toolkit/SKILL.md
    role: 轻量档确定性报告工具链（单状态检查点、原子提交与最终验收）
  - path: .opencode/skills/deepinsight-medium-common/SKILL.md
    role: 标准档团内通用规范
  - path: .opencode/skills/deepinsight-medium-report-toolkit/SKILL.md
    role: 标准档确定性报告工具链
  - path: .opencode/skills/deepinsight-high-common/SKILL.md
    role: 高配档团内通用规范
  - path: .opencode/skills/deepinsight-high-report-toolkit/SKILL.md
    role: 高配档确定性报告工具链
  - path: .opencode/skills/report-render/SKILL.md
    role: 三档共享渲染引擎（visual JSON 契约、HTML 渲染、A4 PDF 导出、包内 echarts/marked 离线内联）
security:
  input_gate: light 无模型安全审查（单状态契约原子提交）；medium 确定性关键词安全检查；high dh-safety-check 模型审查（只拦截明确违法伤害性请求）
  citation_style: 三档共用 shared/citation-style.mjs；正文出现与 requirements.output_format 不一致的标记（[N] vs [SRC-01]）即验收失败
  scripts: high 档 workspace 路径校验（workspace-safe.mjs）；其余档沿用原实现
  quality_gate: 各档网络来源准入门禁（light：engine=mobilework_search 且 tier=high；medium：engine=mobilework_search；high：source_schema_version=2 与 engine 白名单）
  chart_render: 图表数据由 chart-builder 确定性校验组装，HTML 模板禁止 eval；high 档额外核验每个图表数值以同口径出现在正文
  pdf_export: report-pdf CDP 无头浏览器确定性导出，三档统一降级语义（失败不阻塞交付）
  delivery: 三档 workspace 前缀隔离（light-/medium-/high-<run-id>）；HTML/PDF 由 report-render 技能统一渲染
---

# DeepInsight MW 三档量级研究专家团 Skills 声明

编排说明见 `AGENTS.md`，团队清单见 `expert.json`，确定性工具链见 `.opencode/scripts/`（light/ medium/ high/ 三域 + shared/ 共享契约，包根探测后直调），渲染引擎见 `.opencode/skills/report-render/`。

## 功能范围

一个包内提供三条完整档位的深度研究流程，由 `deepinsight-dispatcher` 量级调度：

- **light（轻量档）**：内部材料 / 内外混合 / 公开信息三种研究模式；意图（含最多 2 条消歧）、规划（自动路由、无需确认）、最多两轮研究（第二轮仅补阻断性 P0 缺口）、统一分析与大纲、最多 4 批并行写作、确定性组装、一次可视化渲染（失败确定性降级）。
- **medium（标准档）**：紧凑计划非阻塞展示后立即执行、mobilework_search 直调落盘 + 一次统一提炼、章节上下文并行写作（最长约三万字）、引用后处理与确定性发布兜底。
- **high（高配档）**：最多三轮研究—反思、大纲、分批写作、单轮有界独立证据核验（可带缺口交付）、引用后处理、可视化渲染与确定性发布兜底。

三档统一交付 Markdown、HTML 与 A4 PDF（PDF 导出失败降级交付 Markdown+HTML 并如实说明原因）。

## 安全控制

- **调度与执行分离**：弹窗选档前 dispatcher 不做任何研究动作、不派发 worker、不执行档位脚本；选档后内联执行所选档位契约，只派发该档 worker。用户原始输入逐字进入档位输入协议，不得缩写丢失细节。
- **档位隔离**：三档编排专家与 worker 只允许本档 agent 前缀与脚本目录（dl-*→scripts/light、dm-*→scripts/medium、dh-*→scripts/high）；共享物仅限 report-render 技能、shared/citation-style.mjs 与包内 lib。严禁跨档混装。
- **搜索通道统一**：三档统一使用宿主 mobilework_search，各档只有本档 web-researcher（light 另含 intent 消歧）可调用；已禁用博查通道，无本地搜索 MCP 依赖。
- **引用样式硬校验**：`[N]` / `[SRC-01]` 由 shared/citation-style.mjs 单点实现，三档 postprocess/validate-run 共用；样式漂移即验收失败，不静默降级。
- **渲染安全**：报告 HTML 不使用 eval；图表数据经确定性校验，不合格整块丢弃并报原因；echarts/marked 从包内 lib 离线内联，成品不依赖外网 CDN；PDF 由 CDP 无头浏览器确定性导出，不做视觉循环。
