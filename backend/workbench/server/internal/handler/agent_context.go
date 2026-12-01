package handler

import (
	"fmt"
	"strings"
)

const workteamCLIHint = `业务数据请用 workteam CLI 自查（会话消息只读）：
- workteam session get|messages <session_id>
- workteam issue get <task_id>
- workteam project list|get
- workteam workspace member list
不要声称已发送或修改聊天消息。`

// thickPersonalSeed keeps the current conversation corpus for 1:1 / personal Work.
func thickPersonalSeed(sessionTitle, corpus string) string {
	var b strings.Builder
	if title := strings.TrimSpace(sessionTitle); title != "" {
		fmt.Fprintf(&b, "会话：%s\n", title)
	}
	b.WriteString(strings.TrimSpace(corpus))
	if b.Len() > 0 {
		b.WriteByte('\n')
	}
	b.WriteString(workteamCLIHint)
	return b.String()
}

// thinRoomSeed injects the triggering message + session id; agents should self-fetch history.
func thinRoomSeed(sessionID, message string) string {
	return fmt.Sprintf("当前群聊消息：\n%s\n\nsession_id=%s\n请先用 workteam session messages %s 自查必要上下文，再回答。\n%s",
		strings.TrimSpace(message), sessionID, sessionID, workteamCLIHint)
}

// thinIssueSeed injects the triggering event + task id for task collaboration / auto-run.
func thinIssueSeed(taskID, message string) string {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "（指派或触发执行，无额外评论文本）"
	}
	return fmt.Sprintf("当前任务触发：\n%s\n\ntask_id=%s\n请用 workteam issue get %s 自查任务详情与评论后再行动。\n%s",
		msg, taskID, taskID, workteamCLIHint)
}

// sidechatSeed keeps scoped session/task materials and reminds the model not to write back.
func sidechatSeed(kind, id, scoped string) string {
	return fmt.Sprintf("Sidechat 临时上下文（不写回主群/主任务时间线）\nkind=%s id=%s\n%s\n%s",
		kind, id, strings.TrimSpace(scoped), workteamCLIHint)
}
