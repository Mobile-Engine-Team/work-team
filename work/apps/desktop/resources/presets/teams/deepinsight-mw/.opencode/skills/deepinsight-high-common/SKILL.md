---
name: deepinsight-high-common
description: DeepInsight 深度研究通用规范——证据边界、workspace 契约、宿主 mobilework_search 搜索与落盘约定（高配档）。
metadata:
  version: 1.2.0
---

# DeepInsight 通用规范

完整编排与 DAG 见包根 `AGENTS.md`。本 Skill 供挂载与角色共用约定。

## 标准流程总闸（硬规则）

本团权威流程 = 团长 md 的 **DAG 节点表** + `deepinsight-dag.json` + 本 skill。你只执行被派发的那一个 DAG 节点。

1. **节点与产物**：`subagent_type`、产物文件名必须与派发 prompt 中的 `dag_node` 一致；禁自造文件名与 `*_extra`/`*_2` 字段。
2. **工程优化不改 DAG**：分片/组装走包内脚本；探测失败如实阻塞，禁止宽搜冻结命令。
3. **失败处置**：对象级重写坏片 / 如实报断点——禁止字符级拼 JSON、禁止手搓 HTML/PDF 冒充脚本产物。
3. 验收失败只能：同 task_id 返工 / 原参重派 / 如实阻塞——禁止降级结构、禁止跳过未完成节点假装交付、禁止字符级修补 JSON（只允许对象级重写该片）。

## 搜索（执行流程）

公开检索只使用宿主工具 `mobilework_search`（与轻量档同一通道）：研究员自行从计划/反思文件读取当轮全部查询（单轮上限 16 条），在同一个工具调用回合内一次性并行发出全部查询的调用（并行度由引擎侧控制，Agent 不指定），每条查询 `count` 上限 15，少量或零结果按实际覆盖报告，不为凑数重查；改写同一日期需求的关键词仍须保留日期，不重派绕过。禁止 Google、`websearch`、用 shell/curl 自行检索、打开 URL 或换供应商；搜索返回即最终口径。`webfetch` 只读取真实 URL 的正文，按需核验关键事实；同一失败地址不换工具重试。

## 证据与落盘

- 关键事实必须可追溯；材料未写明的不补全。
- 业务产物写入 `workspace_dir`（Skill 安装目录只读，不作业务输出目录）。
