---
name: a2ui-standard
description: 标准 A2UI 1.0 协议技能：看板/进度/列表等可交互 surface 必须用 createSurface/updateComponents/updateDataModel（或 Express 编译产物），禁止私有 plan/section/final。需要工作区事实时先检索再绑定，不编造数据。
---

# 标准 A2UI（CopilotKit Gen UI 2.0 / A2UI 1.0）

本技能是 **协议合同**，不是工具。取数仍用现有 `query_business` / workteam CLI；你只负责按标准协议写 UI。

## 何时使用

用户要进度面板、看板、列表、分布、对比、可 pin 的数据视图时：

1. 个人 Work 路由返回 `{"kind":"view","markdown":""}`，由产品查询引擎取数后，用本协议生成 surface。
2. 执行态已有真实数据时，直接按下方协议输出 ops，禁止再输出 `{"type":"plan"|"section"|"final"}`。

## 唯一合法线协议（JSON）

每条消息是 **一条** A2UI 1.0 operation（可多行顺序输出），顶层必须带 `"version":"1.0"`：

```json
{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}
{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:1","title":"示例"}]}}}}
{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Column","children":["heading","list"]},{"id":"heading","component":"Heading","text":"任务看板"},{"id":"list","component":"DataTable","rows":{"path":"/collections/d1"}}]}}
```

也允许把一组 ops 包在字面量标签里（不要用 markdown 代码围栏）：

`<a2ui-json>` … JSON array 或单对象 … `</a2ui-json>`

### 操作语义

| Op | 作用 |
|----|------|
| `createSurface` | 新建 surface：`surfaceId` + `catalogId`，可带首批 `components` / `dataModel` |
| `updateComponents` | 按 `id` upsert 扁平组件节点；**root 必须先出现**，父先于子 |
| `updateDataModel` | 按 JSON Pointer `path` 写入/补丁数据 |
| `deleteSurface` | 拆除 surface |

### 组件规则

- 只使用 catalog 里声明的组件（见同目录 `catalog.json`）。工作看板优先：`Column`/`Row`/`Card`/`Heading`/`Text`/`Markdown`/`Stat`/`DataTable`/`List`/`Chart`/`KeyValueList`/`Badge`/`Callout`。
- 节点扁平：`{id, component, ...props}`，children 为子节点 id 数组（或模板绑定）。
- 业务字段用 data binding，不要把工作区字面事实写死在组件 props 里（标题类文案除外）。
- 绑定用 A2UI 标准形式：`{"path":"/collections/d1"}` 或 `{"@path":"/collections/d1"}`（宿主两者都接受）；禁止私有 `RecordList` / `AnswerSummary` 等旧 answer/v1 组件名。
- 同一 `surfaceId` 追问/编辑时继续 `updateComponents` / `updateDataModel`，不要重复 `createSurface`。

### 顺序（流式友好）

1. `createSurface`
2. 尽快 `updateComponents`（先 root/父，再子）让首屏可画
3. `updateDataModel` 填真实查询结果（或与组件交错，但被引用 path 应尽早出现）
4. 不再输出私有 `final` 事件；宿主以 surface 完整且校验通过为完成

## 数据真实性

- 不编造任务/项目/成员。未见记录就用 `Callout`/`Text` 说明检索范围，不要假装有表。
- dataset id（如 `d1`）必须来自本轮已执行查询结果。
- 统计数字来自 data model 或已计算结果绑定，禁止手写「12 条」冒充依据。

## 与旧协议的关系

| 禁止（旧 MobileWork） | 使用（本技能） |
|----------------------|----------------|
| `{"type":"plan"\|"section"\|"final"}` | A2UI 1.0 ops |
| `catalogId: .../answer/v1` | `https://copilotkit.ai/a2ui/catalogs/playground/v1` |
| `RecordList` / `AnswerSummary` / `Prose`… | `DataTable` / `List` / `Heading` / `Markdown` / `Stat`… |

旧 `a2ui` 技能只负责「何时要看板 → kind=view」。**怎么写 UI 以本技能为准。**
