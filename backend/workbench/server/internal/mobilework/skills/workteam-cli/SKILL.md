---
name: workteam-cli
description: 按当前宿主成员权限管理任务、评论、项目、蓝图，查询会话与统一检索；聊天消息只读。
---

# workteam CLI

`workteam` 与 `multica` 是同一二进制。先用 `--help` 查看参数，不猜测命令。不读取或复制凭据。操作以服务端的当前成员权限为准。

- 任务：`workteam issue list|get|create|update|delete`。先查询，确认实际对象 ID。
- 评论：`workteam issue comment list <issue-id>`、`add <issue-id> --content ...`、`delete <comment-id>`。长文本优先 `--content-file ./comment.md`。
- 项目：`workteam project list|get|create|update|delete`。
- 蓝图：`workteam blueprint get <project-id>`；未建草稿时 `get <project-id> --create`。
- 修改蓝图：读取 draft.graph 与 draft.revision，将完整 graph 写到当前工作目录 JSON 文件，执行 `workteam blueprint update <project-id> --revision N --graph-file ./graph.json`。保留无关节点与属性。409 表示并发修改，重新读取并合并。仅保存草稿，由产品中的变更预览和发布流程生效。
- 检索：`workteam search "关键词"`。返回任务、项目、会话、消息、成员、可见智能体与小队，均有 kind/id/source_id；私聊仅本人可见。
- 会话：`workteam session list --kind=all [--q=关键词]`。room 为人类私聊/群聊，agent-chat 为个人智能体会话，workbench 为个人 Work。
- 详情与成员：`workteam session get <id> [--kind=room|agent-chat|workbench]`。
- 上下文：`workteam session messages <id> [--limit=50] [--kind=room|agent-chat|workbench]`。只读，不能代发或改写聊天消息。
- 成员：`workteam workspace member list`。

用户只要求指引时调用 guidance；要求执行时按已授权范围完成并核对 CLI 结果。需要创建/调整看板时使用 a2ui 和 a2ui-standard。Sidechat 的回复仅自己可见，生成草稿后用户可点「填入左侧」再发送。不要把 Sidechat 的讨论自动发布到主会话。
