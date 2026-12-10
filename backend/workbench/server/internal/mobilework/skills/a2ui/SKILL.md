---
name: a2ui
description: 在会话中产出可交互的进度/看板面板；需要真实工作区记录时先用 workteam CLI 取数，不编造数据。UI 协议见 a2ui-standard。
---

# A2UI 面板

当用户询问任务进度、看板、列表、分布或需要可交互视图时：

1. 不要编造任务/项目/成员事实（用户明确允许静态演示时除外，并注明）。
2. 在当前 agent loop 内用 workteam CLI 拉取真实数据。
3. **按 `a2ui-standard` 技能**流式输出 A2UI 1.0 `createSurface` / `updateComponents` / `updateDataModel`；可用 `<a2ui-json>…</a2ui-json>` 包裹。
4. 禁止私有 `plan` / `section` / `final`，禁止 `answer/v1` 私有组件名。
5. 指代「这个」「刚才那些」时，先结合会话历史与 CLI 自查确认范围。

## 修改已有看板

先结合本会话上一版 surface 与数据确定目标，保留用户未要求调整的结构、筛选和范围。数据变更时重新查询 CLI；同一看板使用原 surfaceId，按 a2ui-standard 输出更新组件和数据操作。若上下文没有原 surface，明确说明后重建完整 surface，不声称已修改不存在的持久看板。Sidechat 与主对话使用同一协议；保存为看板使用产品提供的保存入口。
