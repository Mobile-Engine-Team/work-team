package handler

import (
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"mime"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"
)

const visibleRoom = ` FROM collaboration_room r JOIN collaboration_participant p ON p.room_id=r.id
    JOIN member m ON m.id=p.member_id AND m.workspace_id=r.workspace_id
    WHERE r.workspace_id=$1 AND m.user_id=$2 `

func roomError(w http.ResponseWriter, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "对象不可用")
		return
	}
	planWriteError(w, err)
}

func (h *Handler) RoomList(w http.ResponseWriter, r *http.Request) {
	m, task, agent, ok := h.roomReadAccess(w, r)
	if !ok {
		return
	}
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(to_jsonb(rooms) ORDER BY latest DESC,id),'[]') FROM (
        SELECT r.id,r.title,r.kind,r.project_id,(SELECT count(*) FROM inbox_item n WHERE n.workspace_id=$1 AND n.recipient_id=$2 AND n.type='room_message' AND NOT n.read AND n.details->>'room_id'=r.id::text) AS unread,coalesce((SELECT max(created_at) FROM collaboration_message WHERE room_id=r.id),r.created_at) AS latest`+
		visibleRoom+roomTaskReadScope+` AND ($3='' OR strpos(lower(r.title),lower($3))>0 OR EXISTS(SELECT 1 FROM collaboration_message msg WHERE msg.room_id=r.id AND strpos(lower(msg.content),lower($3))>0))) rooms`, m.WorkspaceID, m.UserID, r.URL.Query().Get("q"), task, agent).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, data)
}

func (h *Handler) CreateRoom(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var body struct {
		Files                []workInput `json:"files,omitempty"`
		Title, Kind, Content string
		RequestID            string `json:"request_id"`
		Members              []string
		Agents               []string `json:"agent_ids,omitempty"`
		ProjectID            string   `json:"project_id"`
		SourceRoom           string   `json:"source_room_id,omitempty"`
		SourceConversation   string   `json:"source_conversation_id,omitempty"`
		IncludeWork          bool     `json:"include_work,omitempty"`
		ShareHistory         bool     `json:"share_history,omitempty"`
		ShareHistoryRevision string   `json:"share_history_revision,omitempty"`
		Squads               []string `json:"squad_ids,omitempty"`
		FirstAgent           string   `json:"first_agent_id,omitempty"`
	}
	if !decodeWithFiles(w, r, &body) || !validWorkInputs(w, body.Files) {
		return
	}
	if len(body.Files) > 0 && body.RequestID == "" {
		writeError(w, 422, "附件需要消息请求标识")
		return
	}
	if body.SourceConversation != "" && !body.ShareHistory {
		writeError(w, 422, "请确认新参与者可见完整会话历史")
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	if body.Title == "" || len([]rune(body.Title)) > 100 || (len(body.Members) == 0 && len(body.Agents) == 0 && len(body.Squads) == 0 && body.SourceRoom == "" && body.SourceConversation == "") || len(body.Members) > 100 || len(body.Agents) > 20 || len(body.Squads) > 10 || (body.SourceRoom != "" && (body.Kind != "group" || body.RequestID == "" || body.ProjectID != "" || body.SourceConversation != "")) || (body.SourceConversation != "" && (body.Kind != "group" || body.RequestID == "" || body.SourceRoom != "")) || ((len(body.Agents) > 0 || len(body.Squads) > 0 || body.FirstAgent != "" || body.SourceConversation != "") && body.Kind != "group") || (body.Kind != "direct" && body.Kind != "group") {
		writeError(w, 422, "请填写会话名称并选择参与成员")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var key pgtype.UUID
	var receiptInput []byte
	if body.RequestID != "" {
		receiptInput = receiptWithFiles(body, body.Files)
		key, ok = parseUUIDOrBadRequest(w, body.RequestID, "request_id")
		if !ok {
			return
		}
		if len(body.Content) > 64000 {
			writeError(w, 422, "消息过长")
			return
		}
		if _, err = tx.Exec(ctx, "SELECT id FROM member WHERE id=$1 FOR UPDATE", m.ID); err != nil {
			roomError(w, err)
			return
		}
		var previous string
		var matches bool
		err = tx.QueryRow(ctx, `SELECT receipt.room_id,receipt.input=$3::jsonb FROM room_creation_receipt receipt
 JOIN collaboration_participant cp ON cp.room_id=receipt.room_id AND cp.member_id=receipt.member_id WHERE receipt.member_id=$1 AND receipt.request_id=$2`, m.ID, key, receiptInput).Scan(&previous, &matches)
		if err == nil {
			if !matches {
				writeError(w, 409, "同一请求不能更改会话")
				return
			}
			writeJSON(w, 200, map[string]string{"id": previous})
			return
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			roomError(w, err)
			return
		}
	}
	var project pgtype.UUID
	if body.ProjectID != "" {
		id, ok := parseUUIDOrBadRequest(w, body.ProjectID, "project_id")
		if !ok {
			return
		}
		err = tx.QueryRow(ctx, "SELECT id FROM project WHERE id=$1 AND workspace_id=$2 FOR KEY SHARE", id, m.WorkspaceID).Scan(&project)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	var sourceConv pgtype.UUID
	var history []workHistoryTurn
	var existingRoom pgtype.UUID
	openedExisting := false
	if body.SourceConversation != "" {
		sourceConv, ok = parseUUIDOrBadRequest(w, body.SourceConversation, "source_conversation_id")
		if !ok {
			return
		}
		var convTitle string
		var roomID pgtype.UUID
		err = tx.QueryRow(ctx, `SELECT title,room_id FROM workbench_conversation WHERE id=$1 AND workspace_id=$2 AND owner_id=$3 FOR UPDATE`, sourceConv, m.WorkspaceID, m.UserID).Scan(&convTitle, &roomID)
		if err != nil {
			roomError(w, err)
			return
		}
		if strings.TrimSpace(convTitle) != "" {
			body.Title = convTitle
			if len([]rune(body.Title)) > 100 {
				body.Title = string([]rune(body.Title)[:100])
			}
		}
		if roomID.Valid {
			existingRoom = roomID
			openedExisting = true
		} else {
			history, err = loadWorkHistory(ctx, tx, m, sourceConv)
			if err != nil {
				roomError(w, err)
				return
			}
			revision, _, sources := summarizeWorkHistory(sourceConv, history)
			if (len(sources) != 0 || body.ShareHistoryRevision != "") && body.ShareHistoryRevision != revision {
				writeError(w, 409, "会话历史已变更，请重新查看后确认升级")
				return
			}
			if _, err = h.sideWorkSourceRooms(ctx, m, sources); err != nil {
				roomError(w, err)
				return
			}
		}
	}
	var id pgtype.UUID
	if openedExisting {
		id = existingRoom
		err = tx.QueryRow(ctx, "SELECT r.id"+visibleRoom+" AND r.id=$3 FOR UPDATE OF r", m.WorkspaceID, m.UserID, id).Scan(&id)
		if err != nil {
			roomError(w, err)
			return
		}
	} else if sourceConv.Valid {
		err = tx.QueryRow(ctx, `INSERT INTO collaboration_room(id,workspace_id,owner_id,title,kind,project_id)
			VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, sourceConv, m.WorkspaceID, m.UserID, body.Title, body.Kind, project).Scan(&id)
		if err != nil {
			roomError(w, err)
			return
		}
	} else {
		err = tx.QueryRow(ctx, `INSERT INTO collaboration_room(workspace_id,owner_id,title,kind,project_id) VALUES($1,$2,$3,$4,$5) RETURNING id`, m.WorkspaceID, m.UserID, body.Title, body.Kind, project).Scan(&id)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	members := map[pgtype.UUID]bool{m.UserID: true}
	for _, raw := range body.Members {
		uid, ok := parseUUIDOrBadRequest(w, raw, "member")
		if !ok {
			return
		}
		members[uid] = true
	}
	if body.SourceRoom != "" {
		source, ok := parseUUIDOrBadRequest(w, body.SourceRoom, "source_room_id")
		if !ok {
			return
		}
		var sourceID pgtype.UUID
		if err = tx.QueryRow(ctx, "SELECT r.id"+visibleRoom+" AND r.id=$3", m.WorkspaceID, m.UserID, source).Scan(&sourceID); err != nil {
			roomError(w, err)
			return
		}
		// Only the roster is reused. The new room never links, copies, or exposes old messages/files.
		rows, err := tx.Query(ctx, `SELECT m.user_id FROM collaboration_participant p JOIN member m ON m.id=p.member_id WHERE p.room_id=$1 AND m.workspace_id=$2`, sourceID, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		roster, err := pgx.CollectRows(rows, pgx.RowTo[pgtype.UUID])
		if err != nil {
			roomError(w, err)
			return
		}
		for _, uid := range roster {
			members[uid] = true
		}
	}
	agents := append([]string(nil), body.Agents...)
	firstAgent := body.FirstAgent
	for _, raw := range body.Squads {
		squad, ok := parseUUIDOrBadRequest(w, raw, "squad_id")
		if !ok {
			return
		}
		var name string
		var leader pgtype.UUID
		if err = tx.QueryRow(ctx, "SELECT name,leader_id FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL FOR SHARE", squad, m.WorkspaceID).Scan(&name, &leader); err != nil {
			roomError(w, err)
			return
		}
		var mentioned bool
		if err = tx.QueryRow(ctx, "SELECT room_names_agent($1,$2)", body.Content, name).Scan(&mentioned); err != nil {
			roomError(w, err)
			return
		}
		if !mentioned {
			writeError(w, 409, "小队名称已更新，请重新选择")
			return
		}
		if leader.Valid {
			agents = append(agents, uuidToString(leader))
			if firstAgent == "" {
				firstAgent = uuidToString(leader)
			}
		}
		rows, err := tx.Query(ctx, `SELECT member_type, member_id FROM squad_member WHERE squad_id=$1`, squad)
		if err != nil {
			roomError(w, err)
			return
		}
		type entry struct {
			kind string
			id   pgtype.UUID
		}
		entries, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (v entry, err error) { err = row.Scan(&v.kind, &v.id); return })
		if err != nil {
			roomError(w, err)
			return
		}
		for _, v := range entries {
			if v.kind == "member" {
				members[v.id] = true
			} else if v.kind == "agent" {
				agents = append(agents, uuidToString(v.id))
			}
		}
	}
	if body.FirstAgent != "" {
		agents = append(agents, body.FirstAgent)
	}
	sort.Strings(agents)
	agents = slices.Compact(agents)
	if len(members) > 100 || len(agents) > 20 {
		writeError(w, 422, "新会话邀请人数过多")
		return
	}
	if (len(members) < 2 && len(agents) == 0) || (body.Kind == "direct" && len(members) != 2) {
		writeError(w, 422, "请选择其他工作区成员")
		return
	}
	// Founding members of a brand-new room are not "joins" — suppress relay fan-out.
	if !openedExisting {
		if _, err = tx.Exec(ctx, `SELECT set_config('relay.skip_member_joined', '1', true)`); err != nil {
			roomError(w, err)
			return
		}
	}
	for uid := range members {
		tag, err := tx.Exec(ctx, `INSERT INTO collaboration_participant(room_id,member_id) SELECT $1,id FROM member WHERE workspace_id=$2 AND user_id=$3 ON CONFLICT DO NOTHING`, id, m.WorkspaceID, uid)
		if err != nil {
			roomError(w, err)
			return
		}
		if !openedExisting && tag.RowsAffected() != 1 {
			writeError(w, 422, "成员不可用")
			return
		}
		if openedExisting && tag.RowsAffected() == 0 {
			var present bool
			if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM collaboration_participant p JOIN member me ON me.id=p.member_id WHERE p.room_id=$1 AND me.workspace_id=$2 AND me.user_id=$3)`, id, m.WorkspaceID, uid).Scan(&present); err != nil {
				roomError(w, err)
				return
			}
			if !present {
				writeError(w, 422, "成员不可用")
				return
			}
		}
	}
	for _, raw := range agents {
		agent, ok := parseUUIDOrBadRequest(w, raw, "agent_id")
		if !ok {
			return
		}
		if _, err = h.authorizedRoomAgent(ctx, tx, m, id, agent, nil); err != nil {
			roomError(w, err)
			return
		}
		if _, err = tx.Exec(ctx, `INSERT INTO collaboration_room_agent(room_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, id, agent); err != nil {
			roomError(w, err)
			return
		}
	}
	if (sourceConv.Valid || body.IncludeWork && body.Kind == "group") && !openedExisting {
		if _, err = h.ensureWorkRoomAgent(ctx, tx, m.WorkspaceID, id, m.ID); err != nil {
			roomError(w, err)
			return
		}
	}
	if sourceConv.Valid && !openedExisting {
		if err = h.copyWorkHistoryToRoom(ctx, tx, m, id, history); err != nil {
			roomError(w, err)
			return
		}
		tag, linkErr := tx.Exec(ctx, `UPDATE workbench_conversation SET room_id=$2 WHERE id=$1 AND workspace_id=$3 AND owner_id=$4 AND room_id IS NULL`, sourceConv, id, m.WorkspaceID, m.UserID)
		if linkErr != nil {
			roomError(w, linkErr)
			return
		}
		if tag.RowsAffected() != 1 {
			writeError(w, 409, "当前 Work 会话已打开协作")
			return
		}
	}
	if key.Valid {
		_, err = tx.Exec(ctx, "INSERT INTO room_creation_receipt VALUES($1,$2,$3,$4)", m.ID, key, id, receiptInput)
		if err == nil && strings.TrimSpace(body.Content) != "" {
			var message pgtype.UUID
			err = tx.QueryRow(ctx, `INSERT INTO collaboration_message(room_id,sender_id,request_id,content) VALUES($1,$2,$3,$4) RETURNING id`, id, m.UserID, key, body.Content).Scan(&message)
			if err == nil && firstAgent != "" {
				agent, ok := parseUUIDOrBadRequest(w, firstAgent, "first_agent_id")
				if !ok {
					return
				}
				var mention *string
				if body.FirstAgent != "" {
					mention = &body.Content
				}
				chosen, e := h.authorizedRoomAgent(ctx, tx, m, id, agent, mention)
				if errors.Is(e, errRoomMentionChanged) {
					writeError(w, 409, "提及名称已更新，请重新选择智能体")
					return
				}
				if e != nil {
					roomError(w, e)
					return
				}
				if chosen.SystemKey.Valid && chosen.SystemKey.String == "mobilework" {
					_, err = tx.Exec(ctx, `INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING`, message)
				} else {
					_, err = tx.Exec(ctx, `DELETE FROM collaboration_work WHERE message_id=$1`, message)
					if err == nil {
						_, err = tx.Exec(ctx, `INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2)`, message, agent)
					}
				}
			}
		}
		for _, f := range body.Files {
			if err != nil {
				break
			}
			_, err = tx.Exec(ctx, `INSERT INTO collaboration_message(room_id,sender_id,request_id,content,filename,file_bytes) VALUES($1,$2,gen_random_uuid(),'', $3,$4)`, id, m.UserID, f.Filename, f.Bytes)
		}
		if err != nil {
			roomError(w, err)
			return
		}
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": uuidToString(id)})
}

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

func (h *Handler) TaskFromMessage(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	msg, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "message")
	if !ok {
		return
	}
	var body struct {
		Title, Description, Status, Priority string
		RequestID                            string          `json:"request_id"`
		ProjectID                            json.RawMessage `json:"project_id"`
		AssigneeType                         string          `json:"assignee_type"`
		AssigneeID                           string          `json:"assignee_id"`
		OwnerMemberID                        string          `json:"owner_member_id"`
		StartDate                            string          `json:"start_date"`
		DueDate                              string          `json:"due_date"`
		LabelNames                           []string        `json:"label_names"`
		Attachments                          []string        `json:"attachment_ids"`
		BackgroundSummary                    string          `json:"background_summary"`
		BlockReason                          *string         `json:"block_reason"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	key, ok := parseUUIDOrBadRequest(w, body.RequestID, "request_id")
	if !ok {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.BackgroundSummary = strings.TrimSpace(body.BackgroundSummary)
	if body.Title == "" || len([]rune(body.Title)) > 200 || len(body.Description) > 64000 || len([]rune(body.BackgroundSummary)) > 2000 {
		writeError(w, 422, "请填写有效的任务标题与描述")
		return
	}
	if body.Status == "" {
		body.Status = "backlog" // Preserve the legacy request when no status was supplied.
	}
	if body.Priority == "" {
		body.Priority = "none"
	}
	if !slices.Contains(validIssuePriorities, body.Priority) || len(body.LabelNames) > 50 || len(body.Attachments) > 12 {
		writeError(w, 400, "请核对任务属性、标签或附件数量")
		return
	}
	for i, raw := range body.LabelNames {
		name, err := validateLabelName(raw)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		body.LabelNames[i] = name
	}
	sort.SliceStable(body.LabelNames, func(i, j int) bool { return strings.ToLower(body.LabelNames[i]) < strings.ToLower(body.LabelNames[j]) })
	parseDay := func(raw string) (pgtype.Date, error) {
		if raw == "" {
			return pgtype.Date{}, nil
		}
		day, err := time.Parse(time.DateOnly, raw)
		return pgtype.Date{Time: day, Valid: err == nil}, err
	}
	start, startErr := parseDay(body.StartDate)
	due, dueErr := parseDay(body.DueDate)
	if startErr != nil || dueErr != nil || (start.Valid && due.Valid && due.Time.Before(start.Time)) {
		writeError(w, 400, "请核对开始和截止日期")
		return
	}
	var assignee pgtype.UUID
	if body.AssigneeID != "" {
		assignee, ok = parseUUIDOrBadRequest(w, body.AssigneeID, "assignee_id")
		if !ok {
			return
		}
	}
	assigneeType := pgtype.Text{String: body.AssigneeType, Valid: body.AssigneeType != ""}
	attachments := make([]pgtype.UUID, 0, len(body.Attachments))
	for _, raw := range body.Attachments {
		id, ok := parseUUIDOrBadRequest(w, raw, "attachment_id")
		if !ok {
			return
		}
		if !slices.Contains(attachments, id) {
			attachments = append(attachments, id)
		}
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var project pgtype.UUID
	var content string
	err = tx.QueryRow(ctx, "SELECT r.project_id, (SELECT content FROM collaboration_message WHERE id=$3)"+visibleRoom+` AND r.id=(SELECT room_id FROM collaboration_message WHERE id=$3) FOR UPDATE OF r FOR SHARE OF m,p`, m.WorkspaceID, m.UserID, msg).Scan(&project, &content)
	if err != nil {
		roomError(w, err)
		return
	}
	var issue string
	err = tx.QueryRow(ctx, `SELECT issue_id FROM issue_message_source WHERE message_id=$1 AND ((creator_id=$2 AND request_id=$3) OR normalized_title=lower(trim($4)) OR $5) ORDER BY issue_id LIMIT 1`, msg, m.UserID, key, body.Title, isConversationTaskPrompt(content)).Scan(&issue)
	if err == nil {
		writeJSON(w, 200, map[string]string{"id": issue})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	if body.ProjectID != nil {
		var requested *string
		if err := json.Unmarshal(body.ProjectID, &requested); err != nil {
			writeError(w, 400, "项目不可用")
			return
		}
		project = pgtype.UUID{}
		if requested != nil {
			project, ok = parseUUIDOrBadRequest(w, *requested, "project_id")
			if !ok {
				return
			}
		}
	}
	if status, message := h.validateAssigneePair(ctx, r, uuidToString(m.WorkspaceID), assigneeType, assignee); status != 0 {
		writeError(w, status, message)
		return
	}
	reason, valid := readIssueBlockReason(w, body.Status, body.BlockReason, body.Status == "blocked")
	if !valid {
		return
	}
	result, err := h.IssueService.CreateInTransaction(ctx, tx, service.IssueCreateParams{
		WorkspaceID: m.WorkspaceID, ProjectID: project, CreatorType: "member", CreatorID: m.UserID,
		Title: body.Title, Description: pgtype.Text{String: body.Description, Valid: true},
		Status: body.Status, Priority: body.Priority, AssigneeType: assigneeType, AssigneeID: assignee,
		BlockReason: reason,
		StartDate:   start, DueDate: due, LabelNames: body.LabelNames, AllowDuplicate: true,
	})
	if errors.Is(err, service.ErrProjectNotFound) || errors.Is(err, service.ErrIssueStatusUnavailable) {
		writeError(w, 400, "项目或任务状态不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	owner := m.UserID
	if body.OwnerMemberID != "" {
		parsed, ok := parseUUIDOrBadRequest(w, body.OwnerMemberID, "owner_member_id")
		if !ok {
			return
		}
		if err := h.ensureUserInWorkspace(ctx, m.WorkspaceID, parsed); err != nil {
			writeError(w, 422, "负责人必须是当前空间的成员")
			return
		}
		owner = parsed
	}
	if _, err = tx.Exec(ctx, `UPDATE issue SET owner_member_id=$2 WHERE id=$1`, result.Issue.ID, owner); err != nil {
		roomError(w, err)
		return
	}
	if len(attachments) > 0 {
		// Bind only this member's own unattached uploads in the same transaction.
		tag, err := tx.Exec(ctx, `UPDATE attachment SET issue_id=$1
			WHERE workspace_id=$2 AND uploader_type='member' AND uploader_id=$3 AND id=ANY($4::uuid[])
			AND issue_id IS NULL AND comment_id IS NULL AND chat_session_id IS NULL AND chat_message_id IS NULL
			AND task_id IS NULL AND source_context_id IS NULL`, result.Issue.ID, m.WorkspaceID, m.UserID, attachments)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() != int64(len(attachments)) {
			writeError(w, 400, "部分附件已使用或不可用")
			return
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO issue_message_source(issue_id,message_id,creator_id,request_id,normalized_title,background_summary)
		VALUES($1,$2,$3,$4,lower(trim($5)),$6)`, result.Issue.ID, msg, m.UserID, key, body.Title, body.BackgroundSummary)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": uuidToString(result.Issue.ID)})
}

func (h *Handler) IssueSource(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "issue")
	if !ok {
		return
	}
	if _, ok := h.loadIssueForUser(w, r, uuidToString(id)); !ok {
		return
	}
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce((SELECT jsonb_build_object('id',r.id,'title',r.title,'message_id',s.message_id) FROM issue_message_source s
        JOIN collaboration_message msg ON msg.id=s.message_id JOIN collaboration_room r ON r.id=msg.room_id
        JOIN collaboration_participant p ON p.room_id=r.id AND p.member_id=$3
        WHERE r.workspace_id=i.workspace_id AND s.issue_id=i.id),(SELECT jsonb_build_object('id',c.id,'title',c.title,'kind','work','message_id',msg.id)
 FROM work_message_task s JOIN workbench_message msg ON msg.id=s.message_id JOIN workbench_conversation c ON c.id=msg.conversation_id
 WHERE s.issue_id=i.id AND msg.workspace_id=i.workspace_id AND msg.owner_id=$4),
        (SELECT jsonb_build_object('id',c.id,'title',c.title,'kind','agent-chat','message_id','')
         FROM agent_chat_task t JOIN chat_session c ON c.id=t.session_id
         WHERE t.issue_id=i.id AND c.workspace_id=i.workspace_id AND c.creator_id=$4),'null'::jsonb)
        FROM issue i WHERE i.workspace_id=$1 AND i.id=$2`, m.WorkspaceID, id, m.ID, m.UserID).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	var source issueConversation
	if json.Unmarshal(data, &source) == nil && source.Kind == "agent-chat" {
		var id pgtype.UUID
		if err := id.Scan(source.ID); err != nil || !h.canReadAgentChatSource(r, m, id) {
			data = json.RawMessage("null")
			source = issueConversation{}
		}
	}
	if r.URL.Query().Get("include") == "conversations" {
		h.issueConversations(w, r, m, id, source)
		return
	}
	writeJSON(w, 200, map[string]json.RawMessage{"source": data})
}

func (h *Handler) RoomUpdate(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	var req struct {
		Leave           bool   `json:"leave"`
		NewProject      string `json:"new_project"`
		Title           string
		Members         []string
		AddAgents       []string `json:"add_agents"`
		RemoveAgents    []string `json:"remove_agents"`
		RemoveWorkHosts []string `json:"remove_work_hosts"`
		Revision        int
		Project         string `json:"project_id"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	if req.Leave {
		h.leaveRoom(w, r, m.WorkspaceID, m.UserID, m.ID, id)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" || len([]rune(req.Title)) > 100 || len(req.Members) > 100 || len(req.AddAgents)+len(req.RemoveAgents) > 100 {
		writeError(w, 422, "请核对会话名称和参与成员")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var revision int
	var kind string
	err = tx.QueryRow(ctx, "SELECT r.revision,r.kind"+visibleRoom+" AND r.id=$3 AND r.owner_id=$2 FOR UPDATE OF r", m.WorkspaceID, m.UserID, id).Scan(&revision, &kind)
	if err != nil {
		roomError(w, err)
		return
	}
	if req.Revision != revision {
		writeError(w, 409, "会话成员或归属已更新")
		return
	}
	var project pgtype.UUID
	if title := strings.TrimSpace(req.NewProject); title != "" {
		if len([]rune(title)) > 100 || req.Project != "" {
			writeError(w, 422, "请核对项目名称或所选项目")
			return
		}
		lookup := func() error {
			return tx.QueryRow(ctx, `SELECT id FROM project WHERE workspace_id=$1 AND trim(title)=$2 ORDER BY created_at LIMIT 1 FOR KEY SHARE`, m.WorkspaceID, title).Scan(&project)
		}
		err = lookup()
		if errors.Is(err, pgx.ErrNoRows) {
			writeTx, e := tx.Begin(ctx)
			if e != nil {
				roomError(w, e)
				return
			}
			err = writeTx.QueryRow(ctx, `INSERT INTO project(workspace_id,title,status,lead_type,lead_id,priority) VALUES($1,$2,'planned','member',$3,'none') RETURNING id`, m.WorkspaceID, title, m.UserID).Scan(&project)
			if err == nil {
				err = writeTx.Commit(ctx)
			} else {
				_ = writeTx.Rollback(ctx)
				err = lookup()
			}
		}
		if err != nil {
			roomError(w, err)
			return
		}
	}
	if req.Project != "" {
		project, ok = parseUUIDOrBadRequest(w, req.Project, "project")
		if !ok {
			return
		}
		if err = tx.QueryRow(ctx, "SELECT id FROM project WHERE workspace_id=$1 AND id=$2 FOR KEY SHARE", m.WorkspaceID, project).Scan(&project); err != nil {
			roomError(w, err)
			return
		}
	}
	if req.Members != nil {
		if kind != "group" {
			writeError(w, 422, "私聊不能更换参与者")
			return
		}
		ids := map[pgtype.UUID]bool{m.UserID: true}
		for _, s := range req.Members {
			u, ok := parseUUIDOrBadRequest(w, s, "member")
			if !ok {
				return
			}
			ids[u] = true
		}
		if len(ids) < 2 {
			writeError(w, 422, "请至少保留另一位成员")
			return
		}
		keep := make([]pgtype.UUID, 0, len(ids))
		for uid := range ids {
			keep = append(keep, uid)
		}
		if _, err = tx.Exec(ctx, `DELETE FROM collaboration_participant p USING member m WHERE p.room_id=$1 AND m.id=p.member_id AND NOT(m.user_id=ANY($2::uuid[]))`, id, keep); err != nil {
			roomError(w, err)
			return
		}
		if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_work_host h USING member m WHERE h.room_id=$1 AND h.member_id=m.id AND NOT(m.user_id=ANY($2::uuid[]))`, id, keep); err != nil {
			roomError(w, err)
			return
		}
		if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_agent ra USING agent a
			WHERE ra.room_id=$1 AND ra.agent_id=a.id AND a.system_key='mobilework'
			AND NOT EXISTS(SELECT 1 FROM collaboration_room_work_host h WHERE h.room_id=$1)`, id); err != nil {
			roomError(w, err)
			return
		}
		for uid := range ids {
			if uid == m.UserID {
				continue
			}
			// DO NOTHING on conflict so re-saving the roster does not re-touch rows;
			// only true INSERTs emit room.member_joined.
			tag, e := tx.Exec(ctx, "INSERT INTO collaboration_participant SELECT $1,id FROM member WHERE workspace_id=$2 AND user_id=$3 ON CONFLICT DO NOTHING", id, m.WorkspaceID, uid)
			if e != nil {
				writeError(w, 422, "参与成员不可用")
				return
			}
			if tag.RowsAffected() == 0 {
				var present bool
				if e = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM collaboration_participant p JOIN member me ON me.id=p.member_id WHERE p.room_id=$1 AND me.workspace_id=$2 AND me.user_id=$3)`, id, m.WorkspaceID, uid).Scan(&present); e != nil || !present {
					writeError(w, 422, "参与成员不可用")
					return
				}
			}
		}
	}
	if len(req.AddAgents)+len(req.RemoveAgents)+len(req.RemoveWorkHosts) > 0 {
		if kind != "group" {
			writeError(w, 422, "只能在群聊中调整智能体成员")
			return
		}
		for _, raw := range req.RemoveWorkHosts {
			host, ok := parseUUIDOrBadRequest(w, raw, "work_host")
			if !ok {
				return
			}
			if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_work_host h USING member m
				WHERE h.room_id=$1 AND h.member_id=m.id AND m.user_id=$2`, id, host); err != nil {
				roomError(w, err)
				return
			}
		}
		if len(req.RemoveWorkHosts) > 0 {
			if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_agent ra USING agent a
				WHERE ra.room_id=$1 AND ra.agent_id=a.id AND a.system_key='mobilework'
				AND NOT EXISTS(SELECT 1 FROM collaboration_room_work_host h WHERE h.room_id=$1)`, id); err != nil {
				roomError(w, err)
				return
			}
		}
		for _, raw := range req.RemoveAgents {
			agent, ok := parseUUIDOrBadRequest(w, raw, "agent_id")
			if !ok {
				return
			}
			var builtin bool
			err = tx.QueryRow(ctx, `SELECT coalesce(system_key='mobilework',false) FROM agent WHERE id=$1 AND workspace_id=$2`, agent, m.WorkspaceID).Scan(&builtin)
			if err != nil {
				roomError(w, err)
				return
			}
			if _, err = tx.Exec(ctx, "DELETE FROM collaboration_room_agent WHERE room_id=$1 AND agent_id=$2", id, agent); err != nil {
				roomError(w, err)
				return
			}
			if builtin {
				if _, err = tx.Exec(ctx, "DELETE FROM collaboration_room_work_host WHERE room_id=$1", id); err != nil {
					roomError(w, err)
					return
				}
			}
		}
		for _, raw := range req.AddAgents {
			agent, ok := parseUUIDOrBadRequest(w, raw, "agent_id")
			if !ok {
				return
			}
			// Hold the agent row until the room edit commits, including concurrent archival.
			var locked pgtype.UUID
			var builtin bool
			err = tx.QueryRow(ctx, `SELECT id, coalesce(system_key='mobilework',false) FROM agent WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL FOR SHARE`, agent, m.WorkspaceID).Scan(&locked, &builtin)
			if err != nil {
				roomError(w, err)
				return
			}
			if _, err = h.authorizedRoomAgent(ctx, tx, m, id, locked, nil); err != nil {
				roomError(w, err)
				return
			}
			if builtin {
				if _, err = h.ensureWorkRoomAgent(ctx, tx, m.WorkspaceID, id, m.ID); err != nil {
					roomError(w, err)
					return
				}
				continue
			}
			if _, err = tx.Exec(ctx, "INSERT INTO collaboration_room_agent(room_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING", id, agent); err != nil {
				roomError(w, err)
				return
			}
		}
	}
	_, err = tx.Exec(ctx, "UPDATE collaboration_room SET title=$2,project_id=$3,revision=revision+1 WHERE id=$1", id, req.Title, project)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"id": uuidToString(id), "revision": revision + 1, "title": req.Title, "project_id": project})
}

// A participant can revoke access to their own group history. Lock the
// room first, as in roster updates, so a concurrent invite or edit cannot
// silently overwrite an ownership transfer.
func (h *Handler) leaveRoom(w http.ResponseWriter, r *http.Request, workspaceID, userID, memberID, id pgtype.UUID) {
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var kind string
	var owner pgtype.UUID
	if err = tx.QueryRow(ctx, "SELECT r.kind,r.owner_id"+visibleRoom+" AND r.id=$3 FOR UPDATE OF r", workspaceID, userID, id).Scan(&kind, &owner); err != nil {
		roomError(w, err)
		return
	}
	if kind != "group" {
		writeError(w, 422, "仅群聊支持自行退出")
		return
	}
	var successor pgtype.UUID
	if err = tx.QueryRow(ctx, `SELECT m.user_id FROM collaboration_participant p JOIN member m ON m.id=p.member_id
		WHERE p.room_id=$1 AND m.workspace_id=$2 AND m.id<>$3 ORDER BY p.member_id LIMIT 1 FOR KEY SHARE OF m`, id, workspaceID, memberID).Scan(&successor); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 422, "群聊至少需要保留一位成员，无法退出")
		} else {
			roomError(w, err)
		}
		return
	}
	if owner == userID {
		owner = successor
	}
	if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_work_host WHERE room_id=$1 AND member_id=$2`, id, memberID); err == nil {
		_, err = tx.Exec(ctx, `DELETE FROM collaboration_room_agent ra USING agent a
			WHERE ra.room_id=$1 AND ra.agent_id=a.id AND a.system_key='mobilework'
			AND NOT EXISTS(SELECT 1 FROM collaboration_room_work_host h WHERE h.room_id=$1)`, id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, `DELETE FROM collaboration_participant WHERE room_id=$1 AND member_id=$2`, id, memberID)
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE collaboration_room SET owner_id=$2,revision=revision+1 WHERE id=$1`, id, owner)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"id": uuidToString(id)})
}

// BringRoomWork lets any group participant bring or remove their own Work assistant.
func (h *Handler) BringRoomWork(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var kind string
	err = tx.QueryRow(ctx, "SELECT r.kind"+visibleRoom+" AND r.id=$3 FOR UPDATE OF r", m.WorkspaceID, m.UserID, id).Scan(&kind)
	if err != nil {
		roomError(w, err)
		return
	}
	if kind != "group" {
		writeError(w, 422, "只能在群聊中调整 Work 助手")
		return
	}
	if r.Method == http.MethodDelete {
		tag, e := tx.Exec(ctx, `DELETE FROM collaboration_room_work_host WHERE room_id=$1 AND member_id=$2`, id, m.ID)
		if e != nil {
			roomError(w, e)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 404, "当前会话没有你的 Work 助手")
			return
		}
		if _, err = tx.Exec(ctx, `DELETE FROM collaboration_room_agent ra USING agent a
			WHERE ra.room_id=$1 AND ra.agent_id=a.id AND a.system_key='mobilework'
			AND NOT EXISTS(SELECT 1 FROM collaboration_room_work_host h WHERE h.room_id=$1)`, id); err != nil {
			roomError(w, err)
			return
		}
		if _, err = tx.Exec(ctx, "UPDATE collaboration_room SET revision=revision+1 WHERE id=$1", id); err != nil {
			roomError(w, err)
			return
		}
		if err = tx.Commit(ctx); err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "hosted": false})
		return
	}
	var work pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT id FROM agent WHERE workspace_id=$1 AND system_key='mobilework' AND archived_at IS NULL`, m.WorkspaceID).Scan(&work)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "Work 助手不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if _, err = h.authorizedRoomAgent(ctx, tx, m, id, work, nil); err != nil {
		roomError(w, err)
		return
	}
	hosted, err := h.ensureWorkRoomAgent(ctx, tx, m.WorkspaceID, id, m.ID)
	if err != nil {
		roomError(w, err)
		return
	}
	if hosted {
		_, err = tx.Exec(ctx, "UPDATE collaboration_room SET revision=revision+1 WHERE id=$1", id)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "hosted": hosted})
}

func (h *Handler) RoomAgentNickname(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	room, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	agent, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "agentId"), "agent")
	if !ok {
		return
	}
	var body struct {
		Nickname string `json:"nickname"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	body.Nickname = strings.TrimSpace(body.Nickname)
	if len([]rune(body.Nickname)) > 40 {
		writeError(w, 422, "昵称最多 40 字")
		return
	}
	var owner pgtype.UUID
	err := h.DB.QueryRow(r.Context(), "SELECT r.owner_id"+visibleRoom+" AND r.id=$3 AND r.kind='group'", m.WorkspaceID, m.UserID, room).Scan(&owner)
	if err != nil {
		roomError(w, err)
		return
	}
	if owner != m.UserID {
		writeError(w, 403, "仅会话主人可设置智能体昵称")
		return
	}
	tag, err := h.DB.Exec(r.Context(), `UPDATE collaboration_room_agent SET nickname=$3
		WHERE room_id=$1 AND agent_id=$2 AND EXISTS(SELECT 1 FROM agent a WHERE a.id=$2 AND a.workspace_id=$4 AND a.archived_at IS NULL AND coalesce(a.system_key,'')<>'mobilework')`,
		room, agent, body.Nickname, m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, 404, "智能体不在当前会话中")
		return
	}
	_, _ = h.DB.Exec(r.Context(), "UPDATE collaboration_room SET revision=revision+1 WHERE id=$1", room)
	writeJSON(w, 200, map[string]string{"id": uuidToString(agent), "nickname": body.Nickname})
}

func (h *Handler) MemberProfile(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet {
		var name, realName string
		err := h.DB.QueryRow(r.Context(), `SELECT coalesce(nullif(u.name,''),u.email), coalesce(m.real_name,'')
			FROM member m JOIN "user" u ON u.id=m.user_id WHERE m.id=$1`, m.ID).Scan(&name, &realName)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, map[string]string{"name": name, "real_name": realName})
		return
	}
	var body struct {
		RealName string `json:"real_name"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	body.RealName = strings.TrimSpace(body.RealName)
	if len([]rune(body.RealName)) > 40 {
		writeError(w, 422, "真实姓名最多 40 字")
		return
	}
	var name string
	err := h.DB.QueryRow(r.Context(), `UPDATE member m SET real_name=$2 FROM "user" u
		WHERE m.id=$1 AND u.id=m.user_id
		RETURNING coalesce(nullif(u.name,''),u.email)`, m.ID, body.RealName).Scan(&name)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"name": name, "real_name": body.RealName})
}

// MemberRealNameAdmin lets workspace owners/admins set another member's
// optional real_name (or clear it) for collaboration display.
func (h *Handler) MemberRealNameAdmin(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	if !roleAllowed(m.Role, "owner", "admin") {
		writeError(w, 403, "仅所有者或管理员可设置成员真实姓名")
		return
	}
	var body struct {
		UserID   string `json:"user_id"`
		RealName string `json:"real_name"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	target, ok := parseUUIDOrBadRequest(w, body.UserID, "user_id")
	if !ok {
		return
	}
	body.RealName = strings.TrimSpace(body.RealName)
	if len([]rune(body.RealName)) > 40 {
		writeError(w, 422, "真实姓名最多 40 字")
		return
	}
	var name string
	err := h.DB.QueryRow(r.Context(), `UPDATE member me SET real_name=$3 FROM "user" u
		WHERE me.workspace_id=$1 AND me.user_id=$2 AND u.id=me.user_id
		RETURNING coalesce(nullif(u.name,''),u.email)`, m.WorkspaceID, target, body.RealName).Scan(&name)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"user_id": uuidToString(target), "name": name, "real_name": body.RealName})
}

// MemberDirectory returns workspace members with optional real_name so UI can
// prefer it over login username across chat, tasks, and member lists.
func (h *Handler) MemberDirectory(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	rows, err := h.DB.Query(r.Context(), `SELECT m.id, m.workspace_id, m.user_id, m.role, m.created_at,
		coalesce(u.name,''), coalesce(u.email,''), u.avatar_url, coalesce(m.real_name,'')
		FROM member m JOIN "user" u ON u.id=m.user_id
		WHERE m.workspace_id=$1
		ORDER BY m.created_at ASC`, m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	defer rows.Close()
	type entry struct {
		ID          string  `json:"id"`
		WorkspaceID string  `json:"workspace_id"`
		UserID      string  `json:"user_id"`
		Role        string  `json:"role"`
		CreatedAt   string  `json:"created_at"`
		Name        string  `json:"name"`
		Email       string  `json:"email"`
		AvatarURL   *string `json:"avatar_url"`
		RealName    string  `json:"real_name"`
	}
	out := []entry{}
	for rows.Next() {
		var id, ws, uid pgtype.UUID
		var role, name, email, realName string
		var created pgtype.Timestamptz
		var avatar pgtype.Text
		if err = rows.Scan(&id, &ws, &uid, &role, &created, &name, &email, &avatar, &realName); err != nil {
			roomError(w, err)
			return
		}
		item := entry{
			ID:          uuidToString(id),
			WorkspaceID: uuidToString(ws),
			UserID:      uuidToString(uid),
			Role:        role,
			CreatedAt:   timestampToString(created),
			Name:        name,
			Email:       email,
			RealName:    realName,
		}
		if avatar.Valid && avatar.String != "" {
			url := avatar.String
			item.AvatarURL = &url
		}
		out = append(out, item)
	}
	if err = rows.Err(); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, out)
}

func (h *Handler) ReadRoom(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	var body struct {
		Last       string   `json:"last"`
		MessageIDs []string `json:"message_ids"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	// The desktop reports only messages actually seen. Keep read-through for
	// older clients, but do not allow mixing the two modes.
	if body.MessageIDs != nil {
		if body.Last != "" || len(body.MessageIDs) == 0 || len(body.MessageIDs) > 100 {
			writeError(w, 422, "无效的消息阅读回执")
			return
		}
		messages := make([]pgtype.UUID, 0, len(body.MessageIDs))
		for _, raw := range body.MessageIDs {
			msg, valid := parseUUIDOrBadRequest(w, raw, "message")
			if !valid {
				return
			}
			messages = append(messages, msg)
		}
		tag, err := h.DB.Exec(r.Context(), `UPDATE inbox_item n SET read=true FROM collaboration_message msg
			WHERE msg.room_id=$3 AND msg.id=ANY($4::uuid[]) AND n.details->>'message_id'=msg.id::text
			AND n.type='room_message' AND n.workspace_id=$1 AND n.recipient_type='member' AND n.recipient_id=$2
			AND NOT n.read AND NOT n.archived AND n.details->>'room_id'=$3::uuid::text
			AND EXISTS(SELECT r.id`+visibleRoom+` AND r.id=$3)`, m.WorkspaceID, m.UserID, id, messages)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, map[string]int64{"count": tag.RowsAffected()})
		return
	}
	last, ok := parseUUIDOrBadRequest(w, body.Last, "last")
	if !ok {
		return
	}
	tag, err := h.DB.Exec(r.Context(), `UPDATE inbox_item n SET read=true FROM collaboration_message last,collaboration_message msg
        WHERE last.id=$4 AND last.room_id=$3 AND msg.room_id=$3 AND (msg.created_at,msg.id)<=(last.created_at,last.id)
        AND n.type='room_message' AND n.workspace_id=$1 AND n.recipient_id=$2 AND NOT n.read AND n.details->>'message_id'=msg.id::text
        AND n.details->>'room_id'=$3::uuid::text AND EXISTS(SELECT r.id`+visibleRoom+` AND r.id=$3)`, m.WorkspaceID, m.UserID, id, last)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]int64{"count": tag.RowsAffected()})
}
