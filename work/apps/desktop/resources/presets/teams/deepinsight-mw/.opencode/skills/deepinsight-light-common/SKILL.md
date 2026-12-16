---
name: deepinsight-light-common
description: DeepInsight MW Light 轻量深度研究通用规范——证据边界、单状态契约、mobilework_search 与统一提炼约定。
metadata:
  version: 1.2.0
---

# DeepInsight MW Light 通用规范

完整编排与 DAG 见包根 `AGENTS.md` 与 `.opencode/agents/deepinsight.md`。本 Skill 供挂载与角色共用约定。

## 标准流程总闸（硬规则）

本团权威流程 = 团长 md 的节点表 + `.opencode/pipeline/deepinsight-dag.json` + 本 skill。你只执行被派发的那一个 DAG 节点。

1. **节点与产物**：`subagent_type` 与产物必须与派发 prompt 中的 `dag_node` 一致；禁自造文件名与 `*_extra`/`*_2` 字段。全部语义产物通过 `.commit-*` 临时提交文件经 `pipeline-commit.mjs` 校验后原子合并进 `01-run-state.json`。
2. **轻量不降质**：light 只减少中间输出与轮次（最多两轮研究、单状态、无独立 findings 文件），不降低关键事实引用要求与正文质量。
3. **失败处置**：验收失败只能同 task_id 返工、原参重派或如实阻塞；禁止降级结构、跳过未完成节点假装交付、字符级修补 JSON。
4. **无独立内容审查 Agent**：Writer 在批次内完成引用与完整性自检；确定性脚本只做结构校验，不冒充专家审查。

## 搜索（唯一执行路径）

公开搜索只使用 `mobilework_search`（宿主内置工具，360 通道）：

- **网络研究**：`dl-web-researcher` 从 `01-run-state.json.plan` 读取当轮计划查询，在同一个工具调用回合内一次性并行发出全部查询调用，随后在同一 Task 内完成质量门禁、去重与证据归并；并行度由引擎侧控制，不指定并行数。
- **意图消歧**：`dl-intent-analyst` 允许用 `mobilework_search` 执行最多 2 条小规模查询（每条 count 2–3）确认研究对象实体类型；消歧结果不是正式报告证据，不进入引用注册表。
- 其余 Agent 一律 `mobilework_search: deny`；禁止 `websearch`、`webfetch`、打开 URL、复核搜索服务返回或换供应商。
- count 是上限，少量或零结果按实际覆盖报告，不为凑数重查。
- 搜索返回字段完整（title/url/content/site）的来源可直接进入质量门禁；引用只能覆盖摘要实际表达的范围，摘要没有明确给出的数字、条款或因果不得补全。
- 第一轮网络查询最多 8 个；第二轮最多 3 个且只处理阻断性 P0 缺口；第二轮后强制收敛。

## 证据与落盘

- 关键事实必须可追溯：本地 `local:SRC-*`，网络为搜索元数据中的真实 URL。
- 网络来源必须同时满足 `engine=mobilework_search`、`quality.tier=high`、权威来源类型、直接相关和摘要足以判断证据边界，才允许进入单一 state；被拒来源明细不落盘。
- 证据点必须标记 `evidence_scope`（`full_claim_support` 或 `contextual_only`）；后者只能支撑一般背景和非量化趋势。
- 材料未写明的不补全；冲突并列保留；推断必须标明依据和不确定性。
- 业务产物写入 `workspace_dir`（Skill 安装目录只读，不作业务输出目录）。所有文本 UTF-8 无 BOM；用户原始文件只读。

## 交付边界

默认交付 `50-final-report.md`（完整正文、原生 Markdown 表格、统一引用标记——默认数字 `[N]`，用户明确要求 `[SRC-01]` 等样式时按 `requirements.output_format` 输出并保留编号映射——和唯一参考文献章节，不含占位符）、`30-report.html`（report-render 技能渲染）与 `30-report.pdf`（导出失败降级省略并如实说明原因）。渲染由 `dl-viz` 薄壳调用共享技能 `report-render` 完成；Task 失败走技能脚本纯正文降级，不阻塞 Markdown 与 HTML 交付。
