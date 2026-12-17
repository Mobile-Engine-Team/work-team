package handler

import (
	"context"
	"errors"
	"github.com/multica-ai/multica/server/internal/security"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Both sides must still share the referenced object. Use the very same
// predicate at preview and inside the write, including after reassignment.
const reminderScope = `WITH peers AS (
 SELECT m.user_id FROM member m WHERE m.workspace_id=$1 AND m.user_id IN ($2,$3) AND m.role<>'guest'
), eligible AS (
 SELECT i.xmin::text AS revision, i.title, i.id AS issue_id, '{}'::jsonb AS details
 FROM issue i LEFT JOIN project pr ON pr.id=i.project_id AND pr.workspace_id=i.workspace_id
 WHERE $5::text='task.remind' AND i.id=$4 AND i.workspace_id=$1
 AND (SELECT count(*) FROM peers WHERE user_id=i.owner_member_id OR (i.assignee_type='member' AND user_id=i.assignee_id)
       OR (pr.lead_type='member' AND user_id=pr.lead_id))=2
 UNION ALL
 SELECT r.xmin::text, r.title, NULL::uuid, jsonb_build_object('room_id',r.id)
 FROM collaboration_room r WHERE $5='room.remind' AND r.id=$4 AND r.workspace_id=$1 AND r.kind='group'
 AND (SELECT count(DISTINCT m.user_id) FROM collaboration_participant cp JOIN member m ON m.id=cp.member_id
      JOIN peers ON peers.user_id=m.user_id WHERE cp.room_id=r.id AND m.workspace_id=$1)=2
)`

func (h *Handler) reminderRevision(ctx context.Context, m db.Member, p security.Proposal) (string, error) {
	var stamp string
	var sent bool
	err := h.DB.QueryRow(ctx, reminderScope+` SELECT revision,EXISTS(SELECT FROM work_reminder_receipt WHERE workspace_id=$1 AND sender=$2 AND recipient=$3 AND scope_id=$4 AND sent_day=(now() AT TIME ZONE 'UTC')::date) FROM eligible`, m.WorkspaceID, m.UserID, p.Data["recipient_id"], p.Target, p.Operation).Scan(&stamp, &sent)
	if err != nil {
		return "", errors.New("只能提醒与自己共同参与该任务或群聊的其他成员")
	}
	if sent {
		return "", errors.New("今天已向该成员发送过此事项的提醒")
	}
	return stamp, nil
}

func (h *Handler) deliverWorkReminder(ctx context.Context, m db.Member, p security.Proposal, proposalID, stamp string) error {
	tag, err := h.DB.Exec(ctx, reminderScope+`, sent AS (
        INSERT INTO work_reminder_receipt(proposal_id,workspace_id,sender,recipient,scope_id)
        SELECT $6,$1,$2,$3,$4 FROM eligible WHERE revision=$7 ON CONFLICT DO NOTHING RETURNING *
    ) INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,actor_type,actor_id,details)
      SELECT s.workspace_id,'member',s.recipient,'issue_assigned','info',e.issue_id,
      coalesce(nullif(u.name,''),'团队成员')||' 经 Work 提醒你 · '||e.title,$8,'member',s.sender,e.details||jsonb_build_object('work_reminder',s.proposal_id)
      FROM sent s JOIN "user" u ON u.id=s.sender CROSS JOIN eligible e`, m.WorkspaceID, m.UserID, p.Data["recipient_id"], p.Target, p.Operation, proposalID, stamp, p.Data["content"])
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errors.New("关联已改变或今天已经发送过此提醒")
	}
	return nil
}
