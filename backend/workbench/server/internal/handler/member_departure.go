package handler

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

const departedExecutorReason = "私有智能体的创建者已离组，执行者已停用。请改派可用执行者。"

func prepareDepartingMemberAgents(ctx context.Context, tx pgx.Tx, workspace, user, actor pgtype.UUID) ([]pgtype.UUID, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM agent WHERE workspace_id=$1 AND owner_id=$2
		AND kind='user' AND permission_mode='private' AND archived_at IS NULL
		AND coalesce(system_key,'')='' ORDER BY id FOR UPDATE NOWAIT`, workspace, user)
	if err != nil {
		return nil, err
	}
	agents, err := pgx.CollectRows(rows, pgx.RowTo[pgtype.UUID])
	if err != nil || len(agents) == 0 {
		return agents, err
	}
	if _, err := tx.Exec(ctx, "SELECT set_config('mobilework.departing_member',$1,true)", uuidToString(user)); err != nil {
		return nil, err
	}
	rows, err = tx.Query(ctx, `SELECT id,status FROM issue WHERE workspace_id=$1 AND assignee_type='agent'
		AND assignee_id=ANY($2::uuid[]) AND status NOT IN ('done','cancelled') ORDER BY id FOR UPDATE NOWAIT`,
		workspace, agents)
	if err != nil {
		return nil, err
	}
	type blockedIssue struct {
		ID     pgtype.UUID
		Status string
	}
	issues, err := pgx.CollectRows(rows, pgx.RowToStructByPos[blockedIssue])
	if err != nil {
		return nil, err
	}
	for _, issue := range issues {
		// Preserve attachments and the submitted delivery version. Moving a
		// task out of review here interrupts it and does not decide the review.
		if _, err := tx.Exec(ctx, "SELECT set_config('mobilework.review_issue',$1,true)", uuidToString(issue.ID)); err != nil {
			return nil, err
		}
		_, err := tx.Exec(ctx, `UPDATE issue SET status='blocked',revision=revision+1,updated_at=now(),
			last_activity_at=now(),metadata=COALESCE(metadata,'{}'::jsonb) ||
			jsonb_build_object('departed_executor',assignee_id,'departure_reason',$3::text)
			WHERE workspace_id=$1 AND id=$2`, workspace, issue.ID, departedExecutorReason)
		if err != nil {
			return nil, err
		}
		action := "executor_departed"
		if issue.Status != "blocked" {
			action = "status_changed"
		}
		_, err = tx.Exec(ctx, `INSERT INTO activity_log(workspace_id,issue_id,actor_type,actor_id,action,details)
			VALUES($1,$2,'member',$3,$4,jsonb_build_object('from',$5::text,'to','blocked',
				'source','member_departure','reason',$6::text))`, workspace, issue.ID, actor, action, issue.Status, departedExecutorReason)
		if err != nil {
			return nil, err
		}
	}
	_, err = tx.Exec(ctx, "SELECT set_config('mobilework.review_issue','',true)")
	return agents, err
}

func recordMemberDepartureNotices(ctx context.Context, tx pgx.Tx, workspace, user pgtype.UUID, agents, runtimes []pgtype.UUID) error {
	// Prefer a still-active task owner for an executor vacancy and the project
	// lead for an owner vacancy. Escalate to team admins if that role is vacant.
	_, err := tx.Exec(ctx, `WITH managers AS (
		SELECT user_id FROM member WHERE workspace_id=$1 AND user_id<>$2 AND role IN ('owner','admin')
	), vacancies AS (
		SELECT i.id,i.title,i.owner_member_id,i.project_id,
		       CASE WHEN i.owner_member_id=$2 THEN lead.user_id ELSE owner.user_id END AS next_recipient,
		       concat_ws('；',
		           CASE WHEN i.owner_member_id=$2 THEN '任务负责人已离组' END,
		           CASE WHEN i.assignee_type='member' AND i.assignee_id=$2 AND i.status='in_progress' THEN '当前执行者已离组' END,
		           CASE WHEN i.assignee_type='agent' AND i.assignee_id=ANY($3::uuid[]) THEN '私有智能体已停用' END) AS summary
		FROM issue i LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
		LEFT JOIN member lead ON p.lead_type='member' AND lead.user_id=p.lead_id
		    AND lead.workspace_id=i.workspace_id AND lead.user_id<>$2 AND lead.role<>'guest'
		LEFT JOIN member owner ON owner.user_id=i.owner_member_id AND owner.workspace_id=i.workspace_id
		    AND owner.user_id<>$2 AND owner.role<>'guest'
		WHERE i.workspace_id=$1 AND i.status NOT IN ('done','cancelled') AND (
		    i.owner_member_id=$2 OR (i.status='in_progress' AND i.assignee_type='member' AND i.assignee_id=$2)
		    OR (i.assignee_type='agent' AND i.assignee_id=ANY($3::uuid[])))
	), candidates AS (
		SELECT next_recipient AS recipient,id AS issue_id,'任务分工待接手' AS title,
		    summary || '，请改派接手。' AS body,jsonb_build_object('departed_user',$2::uuid) AS details
		FROM vacancies WHERE next_recipient IS NOT NULL
		UNION ALL
		SELECT m.user_id,v.id,'任务分工待接手',v.summary || '，请改派接手。',jsonb_build_object('departed_user',$2::uuid)
		FROM vacancies v CROSS JOIN managers m WHERE v.next_recipient IS NULL
		UNION ALL
		SELECT m.user_id,NULL,'项目负责人待改派',p.title || ' 的负责人已离组，请指定新的项目负责人。',
		    jsonb_build_object('departed_user',$2::uuid,'project_id',p.id)
		FROM project p CROSS JOIN managers m
		WHERE p.workspace_id=$1 AND p.lead_type='member' AND p.lead_id=$2
		    AND p.status NOT IN ('completed','cancelled','done')
		UNION ALL
		SELECT m.user_id,NULL,'共享智能体的机器待重新绑定',rt.name || ' 有 ' || count(a.id)::text || ' 个共享智能体，请绑定可用机器。',
		    jsonb_build_object('departed_user',$2::uuid,'runtime_id',rt.id)
		FROM agent_runtime rt JOIN agent a ON a.runtime_id=rt.id AND a.workspace_id=rt.workspace_id
		CROSS JOIN managers m
		WHERE rt.workspace_id=$1 AND rt.id=ANY($4::uuid[]) AND a.archived_at IS NULL AND a.permission_mode<>'private'
		GROUP BY rt.id,rt.name,m.user_id
	)
	INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
	SELECT $1,'member',recipient,'member_departure','action_required',issue_id,title,body,details FROM candidates`,
		workspace, user, agents, runtimes)
	return err
}
