---
name: workteam-cli
description: 用 workteam CLI 查询/管理任务、项目、成员与会话；聊天消息只读。
---

# workteam CLI

命令入口：`workteam`（与 `multica` 同二进制）。

## 会话
- `workteam session list [--q=关键词]`
- `workteam session get <session_id>`
- `workteam session messages <session_id> [--limit=50]`（只读）
- `workteam session create --title ... --member ...`
- `workteam session update <id> --title ... --revision N`

禁止：发送或修改聊天消息。

## 任务
- `workteam issue list|get|create|update ...`

## 项目 / 成员
- `workteam project list|get|create|update ...`
- `workteam workspace member list`

鉴权与可见范围以当前调用身份为准；不要越权猜测私聊内容。
