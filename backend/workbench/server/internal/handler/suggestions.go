package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workInsight struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Summary  string   `json:"summary"`
	Evidence []string `json:"evidence"`
	Query    string   `json:"query"`
	Tone     string   `json:"tone"`
	Fresh    bool     `json:"fresh"`
	key      string
	score    int
}

// Only live tasks are input. A risk fingerprint changes when the tasks or their states change.
func loadWorkInsights(ctx context.Context, tx pgx.Tx, m db.Member) ([]workInsight, error) {
	rows, err := tx.Query(ctx, `WITH tasks AS (
		SELECT i.id,i.project_id,coalesce(p.title,'未关联项目') AS project,i.assignee_id,i.assignee_type,i.status,i.due_date,
			i.status IN ('done','cancelled') AS finished,
			(i.status='blocked' OR (i.status NOT IN ('done','cancelled') AND i.due_date < (now() AT TIME ZONE 'Asia/Shanghai')::date)) AS risk
		FROM issue i LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
		WHERE i.workspace_id=$1
	), grouped AS (
		SELECT project_id,project,count(*) AS total,count(*) FILTER (WHERE finished) AS done,
			count(*) FILTER (WHERE NOT finished AND assignee_id IS NULL) AS missing,
			count(*) FILTER (WHERE assignee_type='member' AND assignee_id=$3) AS mine,
			count(*) FILTER (WHERE risk) AS risks,
			md5(string_agg(id::text || '=' || status || '=' || coalesce(due_date::text,''),',' ORDER BY id) FILTER (WHERE risk)) AS fingerprint
		FROM tasks GROUP BY project_id,project
	)
	SELECT coalesce(project_id::text,'unassigned'),project,total,done,missing,mine,risks,coalesce(fingerprint,''),
		(SELECT count(*) FROM collaboration_room r JOIN collaboration_participant cp ON cp.room_id=r.id
		 WHERE r.workspace_id=$1 AND cp.member_id=$2 AND (r.project_id=grouped.project_id OR EXISTS (
			SELECT 1 FROM collaboration_message cm WHERE cm.room_id=r.id AND cm.sender_id=$3 AND strpos(cm.content,grouped.project)>0
		 )))
	FROM grouped`, m.WorkspaceID, m.ID, m.UserID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var choices []workInsight
	for rows.Next() {
		var key, project, fingerprint string
		var total, done, missing, mine, risks, recent int
		if err := rows.Scan(&key, &project, &total, &done, &missing, &mine, &risks, &fingerprint, &recent); err != nil {
			return nil, err
		}
		interest := recent*3 + mine*2
		query := fmt.Sprintf("帮我看看「%s」现在进展怎么样", project)
		if risks > 0 {
			reason := "来自当前协作区任务状态"
			if recent > 0 {
				reason = fmt.Sprintf("您曾在 %d 段会话中关注此项目", recent)
			} else if mine > 0 {
				reason = fmt.Sprintf("其中 %d 项任务由您负责", mine)
			}
			choices = append(choices, workInsight{
				key: "risk:" + key + ":" + fingerprint, score: 10 + risks*2 + interest, Tone: "risk",
				Title: project + "可能需要您关注", Summary: fmt.Sprintf("发现 %d 项阻塞或逾期事项，是否先看看对项目的影响？", risks),
				Evidence: []string{fmt.Sprintf("当前 %d 项任务中，%d 项需要跟进", total, risks), reason}, Query: fmt.Sprintf("帮我看看「%s」有没有卡住的事情", project),
			})
		}
		if done > 0 && done*5 >= total*3 {
			reason := "全部事项已结束，可回顾交付"
			if done < total {
				reason = fmt.Sprintf("仍有 %d 项未结束", total-done)
			}
			choices = append(choices, workInsight{
				key: "close:" + key, score: 7 + interest, Tone: "progress", Title: project + "接近收尾了",
				Summary:  fmt.Sprintf("已有 %d 项完成，或许可以提前梳理验收和剩余事项。", done),
				Evidence: []string{fmt.Sprintf("完成 %d/%d 项任务", done, total), reason}, Query: query,
			})
		}
		if missing > 0 {
			choices = append(choices, workInsight{
				key: "owner:" + key, score: 6 + missing + interest, Tone: "planning", Title: project + "还有事项等待认领",
				Summary:  fmt.Sprintf("有 %d 项未完成任务尚未指定负责人，可能影响下一步推进。", missing),
				Evidence: []string{fmt.Sprintf("%d 项待办缺少负责人", missing), fmt.Sprintf("当前项目共有 %d 项任务", total)}, Query: query,
			})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	patrol, err := loadPatrolInsights(ctx, tx, m)
	if err != nil {
		return nil, err
	}
	choices = append(choices, patrol...)
	sort.Slice(choices, func(i, j int) bool {
		if choices[i].score == choices[j].score {
			return choices[i].key < choices[j].key
		}
		return choices[i].score > choices[j].score
	})
	return choices, nil
}

func findWorkInsight(choices []workInsight, key string) *workInsight {
	for i := range choices {
		if choices[i].key == key {
			return &choices[i]
		}
	}
	return nil
}

func (h *Handler) WorkSuggestion(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var req struct{ Action, ID string }
	if !decodePlan(w, r, &req) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT id FROM member WHERE id=$1 FOR UPDATE", m.ID); err != nil {
		roomError(w, err)
		return
	}
	var id, conv, requestID pgtype.UUID
	var key, prompt string
	var reply any = map[string]any{}
	switch req.Action {
	case "pending", "check":
		err = tx.QueryRow(ctx, `SELECT id,candidate_key FROM work_project_insight
			WHERE workspace_id=$1 AND member_id=$2 AND dismissed_at IS NULL`, m.WorkspaceID, m.ID).Scan(&id, &key)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			break
		}
		err = nil
		if !id.Valid && req.Action == "pending" {
			break
		}
		if !id.Valid {
			var quiet bool
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM work_project_insight WHERE member_id=$1
				AND (shown_at>now()-interval '3 minutes' OR quiet_until>now()))`, m.ID).Scan(&quiet)
			if err != nil || quiet {
				break
			}
		}
		var choices []workInsight
		choices, err = loadWorkInsights(ctx, tx, m)
		if err != nil {
			break
		}
		if id.Valid {
			if choice := findWorkInsight(choices, key); choice != nil {
				choice.ID = uuidToString(id)
				reply = choice
			} else {
				_, err = tx.Exec(ctx, "UPDATE work_project_insight SET dismissed_at=now() WHERE id=$1", id)
			}
			break
		}
		for _, choice := range choices {
			err = tx.QueryRow(ctx, `INSERT INTO work_project_insight(workspace_id,member_id,candidate_key)
				SELECT $1,$2,$3 WHERE NOT EXISTS(SELECT 1 FROM work_project_insight WHERE member_id=$2
				AND candidate_key=$3 AND shown_at>now()-interval '24 hours') RETURNING id`, m.WorkspaceID, m.ID, choice.key).Scan(&id)
			if errors.Is(err, pgx.ErrNoRows) {
				err = nil
				continue
			}
			if err == nil {
				choice.ID, choice.Fresh = uuidToString(id), true
				reply = choice
			}
			break
		}
	case "snooze", "open", "complete":
		id, ok = parseUUIDOrBadRequest(w, req.ID, "suggestion")
		if !ok {
			return
		}
		var dismissed bool
		err = tx.QueryRow(ctx, `SELECT candidate_key,conversation_id,request_id,coalesce(prompt,''),dismissed_at IS NOT NULL
			FROM work_project_insight WHERE workspace_id=$1 AND member_id=$2 AND id=$3`, m.WorkspaceID, m.ID, id).Scan(&key, &conv, &requestID, &prompt, &dismissed)
		if err != nil {
			break
		}
		if req.Action == "snooze" {
			_, err = tx.Exec(ctx, `UPDATE work_project_insight SET dismissed_at=now(),quiet_until=now()+interval '1 hour'
				WHERE id=$1 AND dismissed_at IS NULL`, id)
			break
		}
		if req.Action == "complete" {
			if !conv.Valid {
				writeError(w, 409, "建议尚未打开")
				return
			}
			var tag pgconn.CommandTag
			tag, err = tx.Exec(ctx, `UPDATE work_project_insight SET dismissed_at=coalesce(dismissed_at,now()) WHERE id=$1
				AND EXISTS(SELECT 1 FROM workbench_message msg WHERE msg.id=$2 AND msg.conversation_id=$3 AND msg.workspace_id=$4 AND msg.owner_id=$5)`,
				id, requestID, conv, m.WorkspaceID, m.UserID)
			if err == nil && tag.RowsAffected() == 0 {
				writeError(w, 409, "建议提问尚未发送")
				return
			}
			break
		}
		if !conv.Valid {
			var choices []workInsight
			choices, err = loadWorkInsights(ctx, tx, m)
			if err != nil {
				break
			}
			choice := findWorkInsight(choices, key)
			if dismissed || choice == nil {
				writeError(w, 409, "事项情况已变化，请重新查看")
				return
			}
			prompt = choice.Query
			err = tx.QueryRow(ctx, `INSERT INTO workbench_conversation(workspace_id,owner_id,title)
				VALUES($1,$2,$3) RETURNING id,gen_random_uuid()`, m.WorkspaceID, m.UserID, choice.Title).Scan(&conv, &requestID)
			if err == nil {
				_, err = tx.Exec(ctx, "UPDATE work_project_insight SET conversation_id=$2,request_id=$3,prompt=$4 WHERE id=$1", id, conv, requestID, prompt)
			}
		}
		reply = map[string]any{"conversationId": uuidToString(conv), "requestId": uuidToString(requestID), "prompt": prompt}
	default:
		writeError(w, 422, "无效操作")
		return
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, reply)
}
