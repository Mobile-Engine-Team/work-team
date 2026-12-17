package handler

import (
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"mime"
	"net/http"
	"strings"
)

func (h *Handler) RoomDetail(w http.ResponseWriter, r *http.Request) {
	m, task, agent, ok := h.roomReadAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT jsonb_build_object('id',r.id,'title',r.title,'revision',r.revision,'owner_id',r.owner_id,'kind',r.kind,'project_id',r.project_id,'members',
        (SELECT jsonb_agg(member.user_id) FROM collaboration_participant cp JOIN member ON member.id=cp.member_id WHERE cp.room_id=r.id),
        'work_hosts',(SELECT coalesce(jsonb_agg(jsonb_build_object('user_id',u.id,'name',coalesce(nullif(nullif(me.real_name,''),u.name),u.email),'online',EXISTS(
                SELECT 1 FROM agent a JOIN agent_runtime rt ON rt.id=a.runtime_id
                WHERE a.workspace_id=r.workspace_id AND a.owner_id=u.id AND a.system_key='mobilework' AND a.archived_at IS NULL
                  AND rt.status='online' AND coalesce(rt.last_seen_at, now()-interval '1 day')>now()-interval '2 minutes'
            )) ORDER BY u.name,u.id),'[]')
            FROM collaboration_room_work_host h JOIN member me ON me.id=h.member_id JOIN "user" u ON u.id=me.user_id WHERE h.room_id=r.id),
        'member_presence',(SELECT coalesce(jsonb_object_agg(u.id::text, jsonb_build_object(
            'real_name',coalesce(me.real_name,''),
            'online', me.last_seen_at IS NOT NULL AND me.last_seen_at>now()-interval '2 minutes'
        )),'{}') FROM collaboration_participant cp JOIN member me ON me.id=cp.member_id JOIN "user" u ON u.id=me.user_id WHERE cp.room_id=r.id),
        'agent_nicknames',(SELECT coalesce(jsonb_object_agg(ra.agent_id::text, ra.nickname),'{}')
            FROM collaboration_room_agent ra WHERE ra.room_id=r.id AND btrim(ra.nickname)<>''),
        'project_title',(SELECT p.title FROM project p WHERE p.id=r.project_id AND p.workspace_id=r.workspace_id),
        'linked_tasks',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'title',i.title,'identifier',ws.issue_prefix||'-'||i.number::text,'status',i.status,
              'owner',coalesce(nullif(own.real_name,''),ou.name),
              'executor',coalesce(nullif(ex.real_name,''),eu.name,ag.name),
              'manual',EXISTS(SELECT 1 FROM room_issue_link WHERE room_id=r.id AND issue_id=i.id)) ORDER BY i.number),'[]')
            FROM issue i JOIN workspace ws ON ws.id=i.workspace_id
            LEFT JOIN member own ON own.user_id=i.owner_member_id AND own.workspace_id=i.workspace_id
            LEFT JOIN "user" ou ON ou.id=own.user_id
            LEFT JOIN member ex ON i.assignee_type='member' AND ex.user_id=i.assignee_id AND ex.workspace_id=i.workspace_id
            LEFT JOIN "user" eu ON eu.id=ex.user_id
            LEFT JOIN agent ag ON i.assignee_type='agent' AND ag.id=i.assignee_id AND ag.workspace_id=i.workspace_id
            WHERE i.workspace_id=r.workspace_id AND i.id IN (
              SELECT s.issue_id FROM issue_message_source s JOIN collaboration_message cm ON cm.id=s.message_id WHERE cm.room_id=r.id
              UNION SELECT s.issue_id FROM room_task_receipt s JOIN collaboration_message cm ON cm.id=s.message_id WHERE cm.room_id=r.id
              UNION SELECT issue_id FROM room_issue_link WHERE room_id=r.id)),
        'messages',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',msg.id,'sender_id',msg.sender_id,
        'upgraded',EXISTS(SELECT 1 FROM room_creation_receipt rec WHERE rec.room_id=r.id AND rec.request_id=msg.request_id AND EXISTS(SELECT 1 FROM workbench_conversation wc WHERE wc.id=r.id AND wc.room_id=r.id)),
        'hidden',left(coalesce(msg.content,''),6)='【自动任务】',
        'content',CASE WHEN left(coalesce(msg.content,''),6)='【自动任务】' THEN '' ELSE msg.content END,
        'filename',msg.filename,'created_at',msg.created_at,'invited',msg.invited_names,
        'reply_to',(SELECT jsonb_build_object(
            'id',parent.id,
            'sender_id',parent.sender_id,
            'content',left(coalesce(
                CASE WHEN msg.selected_agent_id IS NOT NULL THEN nullif((SELECT string_agg(cm.content,E'\n' ORDER BY cm.created_at,cm.id)
                    FROM room_agent_turn turn JOIN chat_message cm ON cm.chat_session_id=turn.session_id AND cm.task_id=turn.task_id AND cm.role='assistant'
                    WHERE turn.message_id=parent.id AND turn.agent_id=msg.selected_agent_id),'') END,
                CASE WHEN EXISTS(SELECT 1 FROM collaboration_work child_w WHERE child_w.message_id=msg.id)
                    THEN nullif((SELECT parent_w.answer FROM collaboration_work parent_w WHERE parent_w.message_id=parent.id),'') END,
                parent.content
            ),240),
            'name',coalesce(
                (SELECT coalesce(nullif(ra.nickname,''),a.name) ||
                    CASE WHEN a.permission_mode='private' AND a.owner_id<>$2 AND coalesce(a.system_key,'')<>'mobilework'
                        THEN '（私有智能体）' ELSE '' END FROM agent a
                    LEFT JOIN collaboration_room_agent ra ON ra.room_id=r.id AND ra.agent_id=a.id
                    WHERE a.id=msg.selected_agent_id),
                CASE WHEN EXISTS(SELECT 1 FROM collaboration_work child_w WHERE child_w.message_id=msg.id)
                    THEN (SELECT coalesce(nullif(nullif(me.real_name,''),u.name),u.email)||'的 Work 助手'
                        FROM "user" u LEFT JOIN member me ON me.user_id=u.id AND me.workspace_id=r.workspace_id
                        WHERE u.id=msg.sender_id)
                END,
                (SELECT coalesce(nullif(nullif(me.real_name,''),u.name),u.email)
                    FROM "user" u LEFT JOIN member me ON me.user_id=u.id AND me.workspace_id=r.workspace_id
                    WHERE u.id=parent.sender_id),
                ''
            )
        ) FROM collaboration_message parent WHERE parent.id=msg.reply_to AND parent.room_id=r.id),
        'files',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename) ORDER BY f.position),'[]') FROM collaboration_file f WHERE f.message_id=msg.id),
        'agent',(SELECT jsonb_build_object('id',a.id,'name',coalesce(nullif(ra.nickname,''),a.name) ||
            CASE WHEN a.permission_mode='private' AND a.owner_id<>$2 AND coalesce(a.system_key,'')<>'mobilework'
                THEN '（私有智能体）' ELSE '' END,
            'status',coalesce(t.status,turn.status),'error',turn.error,'answer',(SELECT coalesce(string_agg(cm.content,E'\n' ORDER BY cm.created_at,cm.id),'') FROM chat_message cm WHERE cm.chat_session_id=turn.session_id AND cm.task_id=turn.task_id AND cm.role='assistant')) FROM room_agent_turn turn JOIN agent a ON a.id=turn.agent_id LEFT JOIN collaboration_room_agent ra ON ra.room_id=r.id AND ra.agent_id=a.id LEFT JOIN agent_task_queue t ON t.id=turn.task_id WHERE turn.message_id=msg.id),
        'work',(SELECT jsonb_build_object('status',w.status,'answer',w.answer,'failure',w.failure) FROM collaboration_work w WHERE w.message_id=msg.id),
		'tasks',(SELECT coalesce(jsonb_agg(i.id),'[]') FROM (SELECT issue_id FROM issue_message_source WHERE message_id=msg.id AND normalized_title IS NOT NULL UNION SELECT issue_id FROM room_task_receipt WHERE message_id=msg.id) s JOIN issue i ON i.id=s.issue_id WHERE true AND i.workspace_id=r.workspace_id),
		'read_count',(SELECT count(*)::int FROM inbox_item n WHERE n.type='room_message' AND NOT n.archived AND n.details->>'message_id'=msg.id::text AND n.read),
		'recipient_count',(SELECT count(*)::int FROM inbox_item n WHERE n.type='room_message' AND NOT n.archived AND n.details->>'message_id'=msg.id::text)) ORDER BY msg.created_at,msg.id),'[]') FROM collaboration_message msg WHERE msg.room_id=r.id))`+visibleRoom+roomTaskReadScope+" AND r.id=$3", m.WorkspaceID, m.UserID, id, task, agent).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, data)
}

func (h *Handler) RoomPost(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	var body struct {
		AgentID           string `json:"agent_id"`
		RequestID         string `json:"request_id"`
		ReplyTo           string `json:"reply_to"`
		Content, Filename string
		Bytes             []byte
		Files             []workInput `json:"files"`
		InviteMembers     []string    `json:"invite_members"`
		InviteSquads      []string    `json:"invite_squads"`
	}
	if !decodeWithFiles(w, r, &body) {
		return
	}
	req, ok := parseUUIDOrBadRequest(w, body.RequestID, "request_id")
	if !ok {
		return
	}
	var selected pgtype.UUID
	if body.AgentID != "" {
		selected, ok = parseUUIDOrBadRequest(w, body.AgentID, "agent_id")
		if !ok {
			return
		}
	}
	body.Content = strings.TrimSpace(body.Content)
	if body.Filename != "" || body.Bytes != nil {
		if len(body.Files) != 0 {
			writeError(w, 422, "请使用一种附件格式")
			return
		}
		body.Files = []workInput{{Filename: body.Filename, Bytes: body.Bytes}}
	}
	if !validWorkInputs(w, body.Files) {
		return
	}
	if len(body.Content) > 64000 || (body.Content == "" && len(body.Files) == 0) {
		writeError(w, 422, "消息或附件无效")
		return
	}
	var extras []workInput
	if len(body.Files) > 0 {
		body.Filename, body.Bytes = body.Files[0].Filename, body.Files[0].Bytes
		extras = body.Files[1:]
	}
	tx, err := h.TxStarter.Begin(r.Context())
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(r.Context())
	if len(body.InviteMembers)+len(body.InviteSquads) > 20 {
		writeError(w, 422, "每条消息最多可提及 20 位新协作者")
		return
	}
	members, ok := roomInviteIDs(w, body.InviteMembers)
	if !ok {
		return
	}
	squads, ok := roomInviteIDs(w, body.InviteSquads)
	if !ok {
		return
	}
	var leader pgtype.UUID
	invited := []string{}
	if len(members)+len(squads) > 0 {
		ctx := r.Context()
		var locked pgtype.UUID
		err = tx.QueryRow(ctx, "SELECT r.id"+visibleRoom+" AND r.id=$3 FOR UPDATE OF r", m.WorkspaceID, m.UserID, id).Scan(&locked)
		if err != nil {
			roomError(w, err)
			return
		}
		var replay bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM collaboration_message WHERE room_id=$1 AND sender_id=$2 AND request_id=$3)`, id, m.UserID, req).Scan(&replay)
		if err != nil {
			roomError(w, err)
			return
		}
		if !replay {
			invited, leader, err = h.inviteRoomMentionTargets(ctx, tx, m, id, body.Content, members, squads)
			if errors.Is(err, errRoomMentionChanged) {
				writeError(w, 409, "提及对象已更新，请重新选择")
				return
			}
			if err != nil {
				roomError(w, err)
				return
			}
		}
	}
	var reply pgtype.UUID
	if body.ReplyTo != "" {
		reply, ok = parseUUIDOrBadRequest(w, body.ReplyTo, "reply_to")
		if !ok {
			return
		}
		var sameRoom bool
		err = tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM collaboration_message WHERE id=$1 AND room_id=$2)`, reply, id).Scan(&sameRoom)
		if err != nil {
			roomError(w, err)
			return
		}
		if !sameRoom {
			writeError(w, 422, "只能回复当前会话中的消息")
			return
		}
	}
	var out string
	err = tx.QueryRow(r.Context(), `INSERT INTO collaboration_message(room_id,sender_id,request_id,content,filename,file_bytes,selected_agent_id,invite_members,invite_squads,invited_names,reply_to)
        SELECT r.id,$2,$4,$5,$6,$7,$8,$9,$10,$11,$12`+visibleRoom+` AND r.id=$3
        ON CONFLICT(room_id,sender_id,request_id) DO NOTHING RETURNING id`, m.WorkspaceID, m.UserID, id, req, body.Content, body.Filename, body.Bytes, selected, members, squads, invited, reply).Scan(&out)
	if errors.Is(err, pgx.ErrNoRows) {
		// A retry reads the first delivery decision, even after a squad rotates its leader.
		err = tx.QueryRow(r.Context(), `SELECT msg.id FROM collaboration_message msg WHERE msg.sender_id=$2 AND msg.request_id=$4 AND msg.content=$5 AND msg.filename=$6 AND msg.file_bytes IS NOT DISTINCT FROM $7 AND msg.selected_agent_id IS NOT DISTINCT FROM $8 AND msg.invite_members=$9 AND msg.invite_squads=$10
    AND msg.room_id IN (SELECT r.id`+visibleRoom+` AND r.id=$3)`,
			m.WorkspaceID, m.UserID, id, req, body.Content, body.Filename, body.Bytes, selected, members, squads).Scan(&out)
		if err != nil {
			roomError(w, err)
			return
		}
		names := make([]string, 0, len(extras))
		contents := make([][]byte, 0, len(extras))
		for _, f := range extras {
			names = append(names, f.Filename)
			contents = append(contents, f.Bytes)
		}
		var same bool
		err = tx.QueryRow(r.Context(), `SELECT ARRAY(SELECT filename FROM collaboration_extra_file WHERE message_id=$1 ORDER BY position)=$2::text[]
           AND ARRAY(SELECT content FROM collaboration_extra_file WHERE message_id=$1 ORDER BY position)=$3::bytea[]`, out, names, contents).Scan(&same)
		if err != nil {
			roomError(w, err)
			return
		}
		if !same {
			writeError(w, 409, "请求编号已用于不同附件")
			return
		}
		writeJSON(w, 200, map[string]string{"id": out})
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	var chosen db.Agent
	if selected.Valid {
		// Sticky follow-ups send agent_id without rewriting @ into the body.
		// Only enforce the name match when the message already contains an @.
		var mention *string
		if strings.Contains(body.Content, "@") {
			mention = &body.Content
		}
		chosen, err = h.authorizedRoomAgent(r.Context(), tx, m, id, selected, mention)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, 404, "会话中的智能体不可用")
			} else if errors.Is(err, errRoomMentionChanged) {
				writeError(w, 409, "提及名称已更新，请重新选择智能体")
			} else {
				roomError(w, err)
			}
			return
		}
	}
	if selected.Valid {
		if chosen.SystemKey.Valid && chosen.SystemKey.String == "mobilework" {
			var hostName string
			err = tx.QueryRow(r.Context(), `SELECT coalesce(nullif(u.name,''),u.email) FROM "user" u WHERE u.id=$1`, m.UserID).Scan(&hostName)
			if err != nil {
				roomError(w, err)
				return
			}
			var hosted bool
			hosted, err = h.ensureWorkRoomAgent(r.Context(), tx, m.WorkspaceID, id, m.ID)
			if err != nil {
				roomError(w, err)
				return
			}
			if hosted {
				_, err = tx.Exec(r.Context(), `UPDATE collaboration_message SET invited_names=array_append(invited_names,$2) WHERE id=$1`, out, hostName+"的 Work 助手")
				if err != nil {
					roomError(w, err)
					return
				}
			}
		} else {
			var joined bool
			err = tx.QueryRow(r.Context(), `INSERT INTO collaboration_room_agent(room_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING true`, id, selected).Scan(&joined)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				roomError(w, err)
				return
			}
			if joined {
				_, err = tx.Exec(r.Context(), `UPDATE collaboration_message SET invited_names=array_append(invited_names,$2) WHERE id=$1`, out, chosen.Name)
				if err != nil {
					roomError(w, err)
					return
				}
			}
		}
	}
	for i, f := range extras {
		if _, err = tx.Exec(r.Context(), "INSERT INTO collaboration_extra_file(message_id, position, filename, content) VALUES($1,$2,$3,$4)", out, i+1, f.Filename, f.Bytes); err != nil {
			roomError(w, err)
			return
		}
	}
	lines := strings.Split(body.Content, "\n")
	if isConversationTaskPrompt(body.Content) {
		// This command proposes a task. Text below the first line is context,
		// not a title or consent to create a shared issue.
		_, err = tx.Exec(r.Context(), "INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING", out)
	} else if strings.HasPrefix(strings.ToLower(body.Content), "@work ") && strings.Contains(lines[0], "创建任务") && len(lines) > 1 {
		title := strings.TrimSpace(lines[len(lines)-1])
		if title == "" || len([]rune(title)) > 200 {
			writeError(w, 422, "请在末行填写任务标题（最多 200 字）")
			return
		}
		err = h.createRoomTask(r.Context(), tx, m, id, out, req, title)
	} else if selected.Valid {
		if chosen.SystemKey.Valid && chosen.SystemKey.String == "mobilework" {
			_, err = tx.Exec(r.Context(), "INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING", out)
		} else {
			// The selection wins if the same message also contains a textual @Work.
			_, err = tx.Exec(r.Context(), "DELETE FROM collaboration_work WHERE message_id=$1", out)
			if err == nil {
				_, err = tx.Exec(r.Context(), "INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2)", out, selected)
			}
		}
	} else if namesRoomWork(body.Content) && !leader.Valid {
		// The group trigger does not cover two-person conversations. One explicit
		// request queues one reply without adding a participant or changing access.
		_, err = tx.Exec(r.Context(), "INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING", out)
	} else if leader.Valid {
		// An explicit agent takes priority over the mentioned squad's lead.
		_, err = tx.Exec(r.Context(), "INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING", out, leader)
	} else {
		var target pgtype.UUID
		var builtin bool
		lookup := tx.QueryRow(r.Context(), `SELECT a.id,coalesce(a.system_key='mobilework',false) FROM collaboration_room r
          LEFT JOIN squad s ON r.squad_id=s.id AND s.archived_at IS NULL
          JOIN agent a ON a.workspace_id=r.workspace_id AND a.archived_at IS NULL
          WHERE r.id=$1 AND NOT EXISTS(SELECT 1 FROM collaboration_work WHERE message_id=$3) AND (
            (r.squad_id IS NULL AND a.system_key IS NULL AND room_names_agent($2,a.name))
            OR (s.id IS NOT NULL AND (a.id=s.leader_id OR (room_names_agent($2,a.name) AND EXISTS(SELECT 1 FROM squad_member sm WHERE sm.squad_id=s.id AND sm.member_type='agent' AND sm.member_id=a.id)))))
          ORDER BY (room_names_agent($2,a.name)) DESC,length(a.name) DESC,a.id LIMIT 1`, id, body.Content, out).Scan(&target, &builtin)
		if lookup == nil && builtin {
			_, err = tx.Exec(r.Context(), "INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING", out)
		} else if lookup == nil {
			agent, e := h.Queries.GetAgentInWorkspace(r.Context(), db.GetAgentInWorkspaceParams{ID: target, WorkspaceID: m.WorkspaceID})
			if e != nil {
				err = e
			} else if h.canInvokeAgent(r.Context(), agent, "member", uuidToString(m.UserID), uuidToString(m.UserID), uuidToString(m.WorkspaceID)) {
				_, err = tx.Exec(r.Context(), "INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING", out, target)
			}
		} else if !errors.Is(lookup, pgx.ErrNoRows) {
			err = lookup
		}
	}
	if err == nil {
		err = tx.Commit(r.Context())
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": out})
}

func (h *Handler) RoomFile(w http.ResponseWriter, r *http.Request) {
	m, task, agent, ok := h.roomReadAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "message")
	if !ok {
		return
	}
	var name string
	var bytes []byte
	err := h.DB.QueryRow(r.Context(), `SELECT f.filename,f.content FROM collaboration_file f JOIN collaboration_message msg ON msg.id=f.message_id WHERE f.id=$3 AND msg.room_id IN (SELECT r.id`+visibleRoom+roomTaskReadScope+")", m.WorkspaceID, m.UserID, id, task, agent).Scan(&name, &bytes)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Write(bytes)
}

