---
name: a2ui-standard
description: 标准 A2UI 1.0 协议技能：看板/进度/列表等可交互 surface 必须用 createSurface/updateComponents/updateDataModel，禁止私有 plan/section/final。需要工作区事实时先 CLI 检索再绑定，不编造数据。
---

# 标准 A2UI（CopilotKit Gen UI 2.0 / A2UI 1.0）

本技能是 **协议合同**，不是旁路路由。取数用 workteam CLI；你在同一轮 agent loop 里按标准协议写 UI。

## 何时使用

用户要进度面板、看板、列表、分布、对比、可 pin 的数据视图时：用 CLI 取真实数据后，直接按下方协议输出 ops。

## 唯一合法线协议（JSON）

每条消息是 **一条** A2UI 1.0 operation（可多行顺序输出），顶层必须带 `"version":"1.0"`：

```json
{"version":"1.0","createSurface":{"surfaceId":"board-1","catalogId":"https://copilotkit.ai/a2ui/catalogs/playground/v1"}}
{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"d1":[{"id":"issue:1","title":"示例","status":"todo"}]}}}}
{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Column","children":["heading","list"]},{"id":"heading","component":"Heading","text":"任务看板"},{"id":"list","component":"DataTable","rows":{"@path":"/collections/d1"}}]}}
```

`updateDataModel` 必须真正写入行数据，否则表格只有表头、显示 No rows yet：
- **推荐**：`path:"/"` + `value:{"collections":{"d1":[...行...]}}`
- **也可**：`path:"/collections/d1"` + `value":[...行...]`（同一 collection id 须与 DataTable 的 `@path` 一致）
- 行对象须含可打开的稳定 `id`：任务用真实 UUID 或 identifier（如 `TEAM-9`），也可另加 `issueId`；宿主点击行会打开任务。禁止只写 Markdown 描述而不输出上述 JSON

也允许把一组 ops 包在字面量标签里（不要用 markdown 代码围栏）：

`<a2ui-json>` … JSON array 或单对象 … `</a2ui-json>`

### 操作语义

| Op | 作用 |
|----|------|
| `createSurface` | 新建 surface：`surfaceId` + `catalogID`，可带首批 `components` / `dataModel` |
| `updateComponents` | 按 `id` upsert 扁平组件节点；**root 必须先出现**，父先于子 |
| `updateDataModel` | 按 JSON Pointer `path` 写入/补丁数据 |
| `deleteSurface` | 拆除 surface |

### 组件规则

- 只使用 catalog 里声明的组件（见同目录 `catalog.json`）。工作看板优先：`Column`/`Row`/`Card`/`Heading`/`Text`/`Markdown`/`Stat`/`DataTable`/`List`/`Chart`/`KeyValueList`/`Badge`/`Callout`。
- 节点扁平：`{id, component, ...props}`，children 为子节点 id 数组。
- 绑定必须用 A2UI 1.0 形式 `{"@path":"/collections/d1"}`（不要只用 `path`，运行时不解绑会导致空表）；禁止私有 `RecordList` / `AnswerSummary` 等旧 answer/v1 组件名。
- 同一 `surfaceId` 追问/编辑时继续 `updateComponents` / `updateDataModel`，不要重复 `createSurface`。

### 顺序（流式友好）

1. `createSurface`
2. 尽快 `updateComponents`（先 root/父，再子）让首屏可画
3. `updateDataModel` 填真实查询结果
4. 宿主以 surface 完整且校验通过为完成

## 数据真实性

- 不编造任务/项目/成员。未见记录就用 `Callout`/`Text` 说明检索范围。
- 用户明确允许静态演示时，可用虚构示例并在文案中注明「演示数据」。
- 统计数字来自已检索或计算结果，禁止手写「12 条」冒充依据。

## 与旧协议的关系

| 禁止（旧） | 使用（本技能） |
|----------------------|----------------|
| `{"type":"plan"\|"section"\|"final"}` | A2UI 1.0 ops |
| `catalogId: .../answer/v1` | `https://copilotkit.ai/a2ui/catalogs/playground/v1` |
| 旁路 `kind=view` 路由 | 当前 agent loop 内直接输出 |
