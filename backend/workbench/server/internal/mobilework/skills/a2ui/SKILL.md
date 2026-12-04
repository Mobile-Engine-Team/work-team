---
name: a2ui
description: 在会话中产出可交互的进度/看板面板；需要真实工作区记录时走视图检索，不编造数据。UI 协议见 a2ui-standard。
---

# A2UI 面板（路由）

当用户询问任务进度、看板、列表、分布或需要可交互视图时：

1. 不要编造任务/项目/成员事实。
2. 个人 Work 路由应返回 `{"kind":"view","markdown":""}`，交给产品查询引擎生成真实面板。
3. **面板写法必须遵循 `a2ui-standard` 技能**：流式输出 A2UI 1.0 `createSurface` / `updateComponents` / `updateDataModel`，禁止私有 `plan` / `section` / `final` JSON 事件，禁止 `answer/v1` 私有组件名。
4. 若你在执行态（非路由 JSON），用 workteam CLI 拉取真实数据后再按 `a2ui-standard` 绑定；或提示用户在会话中打开看板视图。
5. 指代「这个」「刚才那些」时，先结合会话历史与 CLI 自查确认范围。
