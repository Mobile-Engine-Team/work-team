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
- **多线 = 并行**：从同一节点拉出多条边，下游同时启动。
- **下一步时机**在「请求执行」上配置：`task_done`（默认）/ `event`（等到状态变更等）/ `immediate`。
- 不要再加独立「等待」节点；旧图画布里的 wait 仍兼容。

## 对话创建流程

1. 问清：听什么（触发+筛选）、谁做（智能体 id）、做什么；若是「请求执行」必须拿到提示词与 agent。
2. 调用创建命令（见下）。
3. 回复里给出自动化 id，并提示可在侧栏「自动任务」打开画布拖拽改编排。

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

新人入群 + 总结示例：

```text
workteam relay create --title 新人入群总结 \
  --trigger room.member_joined \
  --action run --agent <agent_id> \
  --prompt "有新人 {{user_id}} 加入「{{room_title}}」。根据近期消息写一段欢迎，并顺带总结群里在做什么。"
```

「请求执行」的指令不会用成员账号发到群里；智能体最终回复才会作为群聊发言出现。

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

提示词可用变量：`{{room_id}}` `{{issue_id}}` `{{parent_issue_id}}` `{{actor_id}}` `{{user_id}}` `{{content}}` `{{recent_messages}}` 等；多步「请求执行」会共享触发上下文与前述说明。
