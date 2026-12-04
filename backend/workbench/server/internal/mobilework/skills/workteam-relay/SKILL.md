---
name: workteam-relay
description: 用 workteam relay CLI 创建/管理自动任务（触发→通知或请求执行）。
allowed-tools: Bash(workteam relay *)
---

# workteam-relay

配置**工作区全局**自动任务：监听群消息/任务事实/**定时器**，命中后通知人或请求智能体执行。

命令入口：`workteam relay …`（与 `workteam` 同二进制）。

## 何时使用

用户说「建自动任务 / 询价就让助手回复 / 状态变更就通知我 / 每天九点跑一次 / 新人入群总结」等时用本技能。
不要用本技能发送聊天消息；消息仍只读（`session messages`）。

## 工作流语义（画布）

- **连线 = 排队**：A→B 表示 A 完成后再跑 B（默认等本步智能体 `task.completed`）。
- **多线 = 并行**：从同一节点拉出多条边，下游同时启动；边可带 `when.status` 按状态分流。
- **多触发 = 状态机（通用人机协同）**：同一画布可挂多个触发源，**只从命中的触发走出的边进入**。
  - 例：`comment.created`(仅成员) → 建任务并标 `in_progress`
  - `issue.status_changed` + `in_progress` → 修复
  - `issue.status_changed` + `in_review` → 初审并通知人
  - `issue.status_changed` + `done` → 收尾通知
  - 人/审驳回把状态改回 `in_progress` → 修复触发再跑（退回即改状态）
- **下一步时机**在「请求执行」上：`task_done` / `event` / `immediate`。
- 状态/负责人变更**不会**被「防自激」挡住；智能体自己的评论仍会防自激。

## 对话创建流程

1. 问清：听什么（触发+筛选）、谁做（智能体 id）、做什么；若是「请求执行」必须拿到提示词与 agent。
2. 人机闭环优先用**多状态触发**，不要只靠一条长链硬等。
3. 调用创建命令或提示用户在侧栏画布拖拽；给出自动化 id。

## 命令

```text
workteam relay list [--squad <id>]
workteam relay get <id>
workteam relay create --title ... \
  --trigger room.message_created|room.member_joined|issue.created|comment.created|issue.status_changed|issue.assignee_changed|task.completed|task.failed|schedule.at|schedule.every|schedule.cron \
  [--keyword ...] [--room ...] [--issue ...] \
  [--at RFC3339] [--every-seconds N] [--cron "0 9 * * 1-5"] [--timezone Asia/Shanghai] \
  --action run|notify \
  --agent <id> [--prompt ...] \
  [--member <user_id>] [--message ...]
workteam relay update <id> --revision N [--title ...]
workteam relay enable <id>
workteam relay disable <id>
workteam relay runs <id>
workteam relay delete <id>
```

`--squad` 仅在 `--subject-type squad_leader` 时需要；全局任务请用 `--agent`。

## 硬边界

- 不能对人配置 `--action run`（服务端会拒绝）。
- `--action run` 必须有 `--prompt` 与 `--agent`（除非 squad_leader + squad）。
- `schedule.every` 至少 60 秒；`schedule.cron` 为标准五段表达式。
- 鉴权 = 当前调用身份；只能改自己有权管理的自动任务。
- 危险操作（删除 / 对生产群挂执行）先向用户确认。

## 触发短名单

| 产品说法 | `--trigger` |
|---|---|
| 群新消息 | `room.message_created` |
| 新人入群 | `room.member_joined` |
| 任务创建 | `issue.created` |
| 任务新评论 | `comment.created` |
| 状态变更 | `issue.status_changed` |
| 负责人变更 | `issue.assignee_changed` |
| 执行成功/失败 | `task.completed` / `task.failed` |
| 指定时刻 | `schedule.at` + `--at` |
| 周期 | `schedule.every` + `--every-seconds` |
| Cron | `schedule.cron` + `--cron` + `--timezone` |

提示词可用变量：`{{room_id}}` `{{issue_id}}` `{{parent_issue_id}}` `{{actor_id}}` `{{user_id}}` `{{content}}` `{{status}}` `{{recent_messages}}` 等。
