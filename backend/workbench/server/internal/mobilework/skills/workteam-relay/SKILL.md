---
name: workteam-relay
description: 用 workteam relay CLI 创建/管理自动任务（触发→通知或请求执行）。
allowed-tools: Bash(workteam relay *)
---

# workteam-relay

配置**自动任务**：监听群消息/任务事实/**定时器**，命中后通知人或请求智能体执行。创建时需指定归属小队（权限与执行边界）。

命令入口：`workteam relay …`（与 `workteam` 同二进制）。

## 何时使用

用户说「建自动任务 / 询价就让助手回复 / 状态变更就通知我 / 每天九点跑一次」等时用本技能。
不要用本技能发送聊天消息；消息仍只读（`session messages`）。

## 对话创建流程

1. 问清：挂哪个小队（squad id）、听什么（触发+筛选）、谁做、做什么；若是「请求执行」必须拿到提示词。
2. 调用创建命令（见下）。
3. 回复里给出自动化 id，并提示可在侧栏「自动任务」打开画布拖拽改编排。

## 命令

```text
workteam relay list [--squad <id>]
workteam relay get <id>
workteam relay create --squad <id> --title ... \
  --trigger room.message_created|comment.created|issue.status_changed|issue.assignee_changed|task.completed|task.failed|schedule.at|schedule.every|schedule.cron \
  [--keyword ...] [--room ...] [--issue ...] \
  [--at RFC3339] [--every-seconds N] [--cron "0 9 * * 1-5"] [--timezone Asia/Shanghai] \
  --action run|notify \
  [--agent <id>|--subject-type squad_leader] [--prompt ...] \
  [--member <user_id>] [--message ...]
workteam relay update <id> --revision N [--title ...]
workteam relay enable <id>
workteam relay disable <id>
workteam relay runs <id>
workteam relay delete <id>
```

定时示例：

```text
workteam relay create --squad <id> --title 早报 \
  --trigger schedule.cron --cron "0 9 * * 1-5" --timezone Asia/Shanghai \
  --action run --subject-type squad_leader --prompt "汇总昨日进展"
```

## 硬边界

- 不能对人配置 `--action run`（服务端会拒绝）。
- `--action run` 必须有 `--prompt`。
- `schedule.every` 至少 60 秒；`schedule.cron` 为标准五段表达式。
- 鉴权 = 当前调用身份；只能改自己有权管理的自动任务。
- 危险操作（删除 / 对生产群挂执行）先向用户确认。

## 触发短名单（P0）

| 产品说法 | `--trigger` |
|---|---|
| 群新消息 | `room.message_created` |
| 任务新评论 | `comment.created` |
| 状态变更 | `issue.status_changed` |
| 负责人变更 | `issue.assignee_changed` |
| 执行成功/失败 | `task.completed` / `task.failed` |
| 指定时刻 | `schedule.at` + `--at` |
| 周期 | `schedule.every` + `--every-seconds` |
| Cron | `schedule.cron` + `--cron` + `--timezone` |
