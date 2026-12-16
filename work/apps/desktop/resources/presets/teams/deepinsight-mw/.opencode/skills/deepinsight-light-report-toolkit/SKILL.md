---
name: deepinsight-light-report-toolkit
description: DeepInsight MW Light 确定性报告工具链——单状态检查点、原子提交、写作批次规划、确定性组装与最终 Markdown 验收。
metadata:
  version: 1.2.0
---

# DeepInsight MW Light 报告工具链

脚本位于 `.opencode/scripts/`（相对专家团包根目录；包内无本地 MCP）。不调用模型，只处理单一状态 `01-run-state.json` 与最终报告 `50-final-report.md`。

## 执行约定

1. 输出写入 `<workspace_dir>`（Skill/安装目录只读，不作业务输出目录）。
2. 以专家团包根为工作目录执行下列命令；直接运行即可，无需授权。
3. Tool 返回内容仅作结果解析，不当作 shell 命令执行。

## 确定性脚本

```bash
node .opencode/scripts/light/pipeline-state.mjs init <workspace_dir>
node .opencode/scripts/light/pipeline-state.mjs autoroute <workspace_dir>
node .opencode/scripts/light/pipeline-state.mjs start <workspace_dir> <node> <agent> <attempt> <round> [segment=batch-NN]
node .opencode/scripts/light/pipeline-state.mjs complete <workspace_dir> <node> <agent> <attempt> <round> [segment=batch-NN]
node .opencode/scripts/light/pipeline-state.mjs fail <workspace_dir> <node> <agent> <attempt> <round> [segment=batch-NN] <reason>
node .opencode/scripts/light/pipeline-state.mjs skip <workspace_dir> <local_research|web_research> <reason>
node .opencode/scripts/light/pipeline-state.mjs assemble <workspace_dir>
node .opencode/scripts/light/pipeline-state.mjs validate <workspace_dir>
node .opencode/scripts/light/pipeline-commit.mjs stage <workspace_dir> <node> <round>
node .opencode/scripts/light/pipeline-commit.mjs part <workspace_dir> <batch-NN>
node .opencode/scripts/light/validate-run.mjs <workspace_dir>
```

`complete` 会校验各节点的合并契约（高质量来源门禁、轻量标题/URL 目录、引用注册表、质量统计一致性），并在 `outline` 完成时按大纲确定性生成 `writing_plan`。`assemble` 校验全部批次后按 `batch_index` 组装正文、按注册表完整列出含未引用条目的唯一参考文献（引用标记样式遵循 `requirements.output_format`，labeled 时每条附「编号 [SRC-01]」映射注释，列表保持 `N.` 编号以兼容渲染），只写一次 `50-final-report.md`。

## 原子提交（pipeline-commit.mjs）

worker 先用可用的文件写入工具（`write` 或 `edit`，占位文件由编排器预建）把契约 payload 写入 `<workspace_dir>/.commit-<node>-r<N>.json` 或 `.commit-writing-<segment>.md`，编排器串行运行上表对应子命令：脚本校验活动 Task、计划标题、全局引用编号与重复提交，原子合并进 `01-run-state.json`（顺带补齐固定 `engine=mobilework_search` 字段、写入第二轮查询并重建 1..N 连续编号、附统一 label 的引用注册表；`intent` 提交时规范化 `requirements.output_format` 引用样式与标题覆盖，`outline` 提交时校验摘要/第 1 章结构不变式且用户标题覆盖优先），删除临时提交文件并输出 `status=committed` 回执。

## 渲染导出（report-render vendor 技能，确定性）

`dl-viz` 薄壳在 Markdown 组装完成后调用共享技能 `report-render`；编排层兜底使用同一脚本：

```bash
node .opencode/skills/report-render/scripts/render-report.mjs <workspace>/50-final-report.md <workspace>/30-report.html
node .opencode/skills/report-render/scripts/export-report-pdf.mjs <workspace>/30-report.html <workspace>/30-report.pdf
```

无 `50-final-report.visual.json` 时渲染脚本自动降级为纯文本模式（自动切章、含表格、无图表）；不得修改该技能的脚本与模板。

## 失败语义

- `pipeline-commit.mjs` 校验活动 Task、计划标题、全局引用编号与重复提交，失败即拒绝合并（临时提交文件保留供排查）；不得手工编辑 state 绕过。
- `assemble` 拒绝存在未完成批次、标题缺失/重复或未登记引用的组装；失败时保留可恢复 state，不得手工拼接 `50-final-report.md`。
- `validate-run.mjs` 拒绝占位符残留、计划标题缺失、引用未登记、引用样式与 `requirements.output_format` 漂移、表格未闭合、显式字数不达标和 `.commit-*` 提交文件残留；验收结果无论成败都原子写入 `execution.delivery_validation` 回执（失败时 `execution.status=validation_failed` 并保留失败清单），只有验收通过才能宣称交付，且最终完成声明必须引用该回执。
- 任何脚本失败都如实报告阻塞节点并保留可恢复 workspace，禁止手工补写产物绕过。
