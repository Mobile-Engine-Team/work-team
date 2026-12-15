package handler

import (
	"fmt"
	"strings"
)

const workteamCLIHint = `业务数据请用 workteam CLI 自查（会话消息只读）：
- workteam session list [--kind=all]；session get|messages <session_id> [--kind=room|agent-chat|workbench]
- workteam issue list|get|create|update|delete；issue comment list|add|delete（先 --help 核对参数）
- workteam project list|get|create|update|delete
- workteam blueprint get|update <project_id>（修改草稿需要 revision，冲突时重新读取）
- workteam search <关键词>（统一检索当前成员可见的业务对象）
- workteam workspace member list
按当前宿主成员权限执行已授权的操作，不得绕过服务端权限。
不要声称已发送或修改聊天消息。`

const autoTaskRoomHint = `这是工作区「自动任务」触发的后台指令，不会作为某位成员的聊天发言展示。
你的最终回复会直接出现在群聊里，作为智能体发言，所有成员都能看到。
请直接写出要发到群里的正文；不要说「CLI 不支持发消息」、不要让用户手动粘贴、不要复述指令原文或 UUID。
如需核对群聊记录，可用 workteam session messages（只读）。`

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
	msg := strings.TrimSpace(message)
	if strings.HasPrefix(msg, "【自动任务】") {
		return fmt.Sprintf("%s\n\n指令：\n%s\n\nsession_id=%s\n", autoTaskRoomHint, msg, sessionID)
	}
	return fmt.Sprintf("当前群聊消息：\n%s\n\nsession_id=%s\n请先用 workteam session messages %s 自查必要上下文，再回答。\n%s",
		msg, sessionID, sessionID, workteamCLIHint)
}

// roomWorkSeed keeps recent visible room turns for @Work (same materials Sidechat
// already injects) and still points at session_id for further CLI self-fetch.
// Built-in Work answers via collaboration_work rather than room_agent_turn, so
// online CLI room scope is narrower than custom agents; server-side history
// avoids depending solely on that path for referential replies.
func roomWorkSeed(sessionID, message, recent string) string {
	recent = strings.TrimSpace(recent)
	if strings.HasPrefix(strings.TrimSpace(message), "【自动任务】") && recent != "" {
		return "近期可见群聊记录：\n" + recent + "\n\n" + thinRoomSeed(sessionID, message)
	}
	if recent == "" {
		return thinRoomSeed(sessionID, message)
	}
	return fmt.Sprintf("近期可见群聊记录：\n%s\n\n当前群聊消息：\n%s\n\nsession_id=%s\n如需核对更多消息或关联对象，再用 workteam session messages %s 自查。\n%s",
		recent, strings.TrimSpace(message), sessionID, sessionID, workteamCLIHint)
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
		kind, id, strings.TrimSpace(scoped), workteamCLIHint) + "\n" + sidechatSourceID(kind, id)
}

func sidechatSourceID(kind, id string) string {
	switch kind {
	case "room", "agent-chat", "workbench":
		return "session_id=" + id
	case "issue", "archived-issue":
		return "task_id=" + id
	case "blueprint":
		return "project_id=" + id
	}
	return ""
}
