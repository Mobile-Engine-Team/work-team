---
name: deepinsight-medium-common
description: DeepInsight MW Medium 轻量深度研究通用规范——证据边界、workspace 契约、宿主 mobilework_search 检索与统一提炼约定。
metadata:
  version: 1.0.0
---

# DeepInsight MW Medium 通用规范

完整编排与 DAG 见包根 `AGENTS.md` 与 `.opencode/agents/deepinsight-medium.md`。本 Skill 供挂载与角色共用约定。

## 标准流程总闸（硬规则）

本团权威流程 = 团长 md 的 Light DAG 节点表 + `.opencode/pipeline/deepinsight-dag.json` + 本 skill。你只执行被派发的那一个 DAG 节点。

1. **节点与产物**：`subagent_type`、产物文件名必须与派发 prompt 中的 `dag_node` 一致；禁自造文件名与 `*_extra`/`*_2` 字段。
2. **轻量不降质**：light 只减少中间输出与轮次（最多两轮研究），不降低关键事实引用要求与正文质量。
3. **失败处置**：验收失败只能同 task_id 返工、原参重派或如实阻塞；禁止降级结构、跳过未完成节点假装交付、字符级修补 JSON。
4. **无独立内容审查 Agent**：Writer 在批次内完成引用与完整性自检；确定性脚本只做结构校验，不冒充专家审查。

## 搜索（唯一执行路径）

公开搜索只使用宿主工具 `mobilework_search`（与轻量/高配档同一通道）：计划内全部查询在同一个工具调用回合并行发出；`dm-web-researcher` 拥有文件写入权限，把工具返回的标准 `title/url/content/site` 字段**原样**自行写入 `05-web-search-raw-N.json`，统一提炼与 P0 自评（evidence_points、requirement_coverage、blocking_p0_gaps、follow_up_web_queries、claims_to_avoid）写入 `05-web-findings-N.meta.json` 骨架——写入之外任何一方不得改写字段内容或从提炼结果反推；`finalize-web-research.mjs` 交叉校验引用并派生来源池与查询轨迹，编排层只校验与登记，不搬运正文（回执 `mode=tool_missing` 时例外中转一次）。并行度由引擎侧按其最大并发执行，本规范不指定并行数。禁止 `websearch`、`webfetch`、打开 URL 或复核搜索服务返回，禁止搜索—推理—再搜索循环。反思已合并进研究节点：轮次路由由 meta 自评字段确定性决定。

搜索返回字段完整的来源可直接进入引用池；引用只能覆盖摘要实际表达的范围，摘要没有明确给出的数字、条款或因果不得补全。

## 证据与落盘

- 关键事实必须可追溯：本地 `local:SRC-*`，网络为搜索元数据中的真实 URL。
- 材料未写明的不补全；冲突并列保留；推断必须标明依据和不确定性。
- 第一轮网络查询最多 8 个；第二轮最多 3 个且只处理阻断性 P0 缺口；第二轮后强制收敛。
- 业务产物写入 `workspace_dir`（Skill 安装目录只读，不作业务输出目录）。所有文本 UTF-8 无 BOM；用户原始文件只读。

## 交付边界

默认交付 `20-report.md`、`30-report.html`、`30-report.pdf` 与 `40-stats.json`。PDF 导出失败时降级交付 Markdown 与 HTML 并记录原因；不得因打印、字体、截图或视觉微调延迟交付。
