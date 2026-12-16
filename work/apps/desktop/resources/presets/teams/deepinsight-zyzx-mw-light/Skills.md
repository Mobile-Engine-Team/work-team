---
name: deepinsight-zyzx-mw-light
version: 1.4.0
description: 智慧巡察轻量整编专家团：本地材料深读、按需问题归并、深度研判与写作批次并行（纯Markdown直写交接），组装验收后由 report-render 技能一次产出图表方案、HTML 与 A4 PDF（失败确定性降级）。
permissions:
  read: 读取用户材料与研究 workspace（worker 仅限 commits 投影与提交文件，不读整个 state；zyzx-viz 只读最终报告与技能契约）
  write/edit: worker 用可用的文件写入工具写入 commits/* 临时提交文件（由 start 预建、commit 合并后即删）；编排器写 input.json、状态、分段正文与最终报告；zyzx-viz 写 visual JSON、HTML 与 PDF
  bash: 编排代理仅允许 node .opencode/scripts/runtime.mjs *、report-render 两个渲染导出脚本与包根探测只读命令；本地材料 worker 仅允许 runtime.mjs context/evidence 投影命令；zyzx-viz 仅允许 report-render 渲染导出脚本
  search: 仅 zyzx-web-researcher 可调用 mobilework_search 执行一次净化公共制度查询，其余 agent 一律 deny；禁止 websearch/webfetch
  subagent: 仅主编排可派发 zyzx-* 二层专家（subagent_depth=1），worker 不得再派发
  todo: 全层级禁用 todowrite/todoread，进度由真实专家 Task 与 runtime 状态展示
  skill: 仅 zyzx-viz 加载 report-render（vendor 共享渲染引擎，edit_policy=preserved，不得为单团队修改其脚本与模板）
skills:
  - path: AGENTS.md
    role: 运行时编排说明
  - path: .opencode/skills/report-render/SKILL.md
    role: vendor 共享渲染引擎（viz 契约、HTML 渲染、A4 PDF 导出，含 chart-builder 与 report-pdf 内嵌依赖）
security:
  input_gate: 无模型安全审查；单状态契约由 runtime.mjs commit 门禁原子校验
  scripts: workspace 路径校验与跨进程锁；运行快照固定版本，upgrade-run 显式受控切换
  quality_gate: 共性需独立单位或独立业务条线证据；未定位数字不进图表；引用与内部标签由脚本门禁检查
  chart_render: 图表数据由 chart-builder 确定性校验组装（扁平数据、单位/长度/占比校验，坏图整块丢弃并报原因），HTML 模板禁止 eval
  pdf_export: report-pdf CDP 无头浏览器确定性导出（中文字体注入校验、图表等待），失败降级不阻塞交付
  delivery: 50-final-report.md 只写一次；HTML/PDF 由 zyzx-viz 按技能契约生成，失败确定性降级并如实披露；complete/partial 以 delivery 回执为准
---

# DeepInsight ZYZX MW Light 智慧巡察轻量专家团 Skills 声明

编排说明见 `AGENTS.md`，团队清单见 `expert.json`，确定性运行引擎见 `.opencode/scripts/runtime.mjs`（无本地 MCP，包根探测后直调），渲染引擎见 `.opencode/skills/report-render/`，测试见 `.opencode/tests/test-runtime.mjs`。

## 功能范围

多份巡察报告、问题清单、业务底稿和整改材料的本地整编：需求与逐章要求台账（用户指定要求文件在规划前缓存，无需计划确认）、分批材料深读（最多 5 批一波并行，一次缓存原文）、按需共性研判（planning 判定 needs_consolidation）与必经章节蓝图并行、确定性证据对齐、写作批次并行（多个写作专家同回合派发，每个负责一组自然章节/子节，正文纯 Markdown 直写、脚本兼容旧 JSON 包装）、确定性组装与一次结构验收。单次派发与原运行局部修订：章节契约冲突返回 needs_alignment 只编辑现有提交，要求台账变更走 reconcile-requirements 且保留全部已完成成果。验收后必经一次 `zyzx-viz`：按 viz 契约产出 `50-final-report.visual.json`（图表数量由报告内真实、可比且有独立分析价值的数据决定，不设上限；零图需说明原因），渲染 `30-report.html`、导出 `30-report.pdf`；Task 失败由编排层用同一技能脚本确定性降级（纯正文 HTML，表格与参考文献完整保留；PDF 失败降级省略并如实说明）。默认禁网；仅用户明确授权的公共制度查询由 `zyzx-web-researcher` 用 `mobilework_search` 执行一次。

## 安全控制

- 第二层 worker 硬权限隔离：`mobilework_search` 仅 `zyzx-web-researcher` 可调用，主编排 Agent 与其余 worker 一律 deny；全包禁止 `websearch`/`webfetch` 权限。
- 编排 bash 限定 `node .opencode/scripts/runtime.mjs *` 与 report-render 渲染导出脚本白名单加包根探测只读命令；本地材料 worker 仅允许 runtime.mjs 的 context/evidence 投影命令；zyzx-viz 只能执行 report-render 技能的渲染导出脚本。
- worker 产物只能通过 `commits/*` 临时提交文件经 `runtime.mjs commit` 门禁校验后原子合并进单一状态；禁止手工编辑 state 或落盘独立 findings。
- 语义环节单次派发：`start` 拒绝重复派发与重开已完成步骤；统计不重复计数、不自动合计金额；未定位数字不进图表；材料未说明整改状态不解释为未整改。
- 渲染链路确定性：图表数据经 chart-builder 校验组装（不合格整块丢弃并报原因）；报告 HTML 不使用 eval；PDF 由 CDP 无头浏览器确定性导出，不做视觉循环；没有真实 zyzx-viz Task 调用或降级执行不得宣称可视化已完成。

## 渲染纪律

巡察正式材料使用完整长文，图表应服务分析，不让数字卡片替代问题事实。不同单位、期间或范围的金额不直接合计；共性、个性与典型标签不是互斥总量；材料未说明整改状态不能作为"未整改"绘图。正文中的 `[N]` 数字引用由渲染引擎识别为可点击锚链，不得改写或包装。Markdown 是核心交付物，PDF 失败只降级不阻塞 Markdown 与 HTML 交付。
