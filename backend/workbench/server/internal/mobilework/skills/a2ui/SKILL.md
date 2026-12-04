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
