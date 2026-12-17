package handler

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Triggered room turns must not read messages sent after their own trigger.
// Include completed Work and custom agent replies attached to the last 5 messages.
func (h *Handler) roomRecentContext(ctx context.Context, m db.Member, id pgtype.UUID, trigger string) (string, error) {
	var input string
	err := h.DB.QueryRow(ctx, `SELECT r.title || E'\n当前群 ID：'||r.id::text||E'\n可见群成员（姓名与用户 UUID）：'||coalesce((SELECT string_agg(person.label,'、') FROM (SELECT coalesce(u.name,'成员')||' '||u.id::text AS label FROM collaboration_participant cp JOIN member mem ON mem.id=cp.member_id JOIN "user" u ON u.id=mem.user_id WHERE cp.room_id=r.id AND mem.workspace_id=r.workspace_id ORDER BY mem.id LIMIT 80) person),'') || E'\n' || coalesce((
 SELECT E'关联任务（实时状态）：\n' || string_agg(ws.issue_prefix || '-' || i.number::text || ' ' || i.title || '：' || i.status,E'\n' ORDER BY i.number) || E'\n'
 FROM issue i JOIN workspace ws ON ws.id=i.workspace_id WHERE i.workspace_id=r.workspace_id AND i.id IN (
   SELECT s.issue_id FROM issue_message_source s JOIN collaboration_message cm ON cm.id=s.message_id WHERE cm.room_id=r.id
   UNION SELECT s.issue_id FROM room_task_receipt s JOIN collaboration_message cm ON cm.id=s.message_id WHERE cm.room_id=r.id
   UNION SELECT issue_id FROM room_issue_link WHERE room_id=r.id)), '') || coalesce((SELECT string_agg(recent.content,E'\n' ORDER BY recent.created_at,recent.id) FROM (
 SELECT cm.id,cm.created_at,'成员：' || cm.content || CASE WHEN cw.status='completed' THEN E'\nWork：' || cw.answer ELSE '' END || coalesce((SELECT E'\n智能体：' || string_agg(reply.content,E'\n' ORDER BY reply.created_at,reply.id) FROM room_agent_turn t JOIN chat_message reply ON reply.chat_session_id=t.session_id AND reply.task_id=t.task_id JOIN agent_task_queue task ON task.id=t.task_id AND task.status='completed' WHERE t.message_id=cm.id AND reply.role='assistant'),'') AS content
 FROM collaboration_message cm LEFT JOIN collaboration_work cw ON cw.message_id=cm.id
 WHERE cm.room_id=r.id AND ($4='' OR (cm.created_at,cm.id)<=(SELECT created_at,id FROM collaboration_message WHERE id=nullif($4,'')::uuid AND room_id=r.id))
 ORDER BY cm.created_at DESC,cm.id DESC LIMIT 5) recent),'')`+visibleRoom+` AND r.id=$3`, m.WorkspaceID, m.UserID, id, trigger).Scan(&input)
	return input, err
}

// Private histories stay owner-scoped and exclude the current task and future
// turns. ConversationContext handles model-budget compression after loading.
func (h *Handler) privateChatContext(ctx context.Context, m db.Member, id pgtype.UUID, task string) (string, error) {
	var title string
	if err := h.DB.QueryRow(ctx, `SELECT title FROM chat_session WHERE id=$1 AND workspace_id=$2 AND creator_id=$3`, id, m.WorkspaceID, m.UserID).Scan(&title); err != nil {
		return "", err
	}
	rows, err := h.DB.Query(ctx, `SELECT cm.role,cm.content FROM chat_message cm WHERE cm.chat_session_id=$1 AND cm.message_kind<>'channel_command'
 AND (NOT cm.channel_ingested OR cm.channel_media_pending_until IS NULL OR cm.channel_media_pending_until<now())
 AND ($2='' OR (cm.task_id IS DISTINCT FROM nullif($2,'')::uuid AND cm.created_at<(SELECT min(created_at) FROM chat_message WHERE task_id=nullif($2,'')::uuid AND role='user')))
 ORDER BY cm.created_at,cm.id`, id, task)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	turns := []workbench.ContextTurn{}
	for rows.Next() {
		var role, content string
		if err = rows.Scan(&role, &content); err != nil {
			return "", err
		}
		if role == "user" {
			turns = append(turns, workbench.ContextTurn{Question: content, Kind: "chat"})
		} else if role == "assistant" {
			if len(turns) == 0 {
				turns = append(turns, workbench.ContextTurn{Kind: "chat"})
			}
			turns[len(turns)-1].Answer += content + "\n"
		}
	}
	return strings.TrimSpace(title) + "\n" + workbench.ConversationContext(turns, false), rows.Err()
}
