package handler

import (
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"net/http"
	"slices"
	"sort"
	"strings"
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
	h.createRoom(w, r, "", "")
}

// Only the reviewed action path can supply an existing group and history stamp.
func (h *Handler) createRoom(w http.ResponseWriter, r *http.Request, reviewedGroup, expected string) {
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
	if _, err = tx.Exec(ctx, `SELECT set_config('workbench.inviter',$1,true)`, uuidToString(m.ID)); err != nil {
		roomError(w, err)
		return
	}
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
	if reviewedGroup != "" {
		existingRoom = parseUUID(reviewedGroup)
		var current string
		if err = tx.QueryRow(ctx, reviewedRoomSQL+" FOR UPDATE OF r", m.WorkspaceID, m.UserID, existingRoom).Scan(&current); err != nil || current != expected {
			writeError(w, 409, "群成员或历史已变化，请重新确认")
			return
		}
		openedExisting = true
	}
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
	var squadLeaders []pgtype.UUID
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
			squadLeaders = append(squadLeaders, leader)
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
	if reviewedGroup != "" {
		if _, err = tx.Exec(ctx, `UPDATE collaboration_room SET revision=revision+1 WHERE id=$1`, id); err != nil {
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
			err = tx.QueryRow(ctx, `INSERT INTO collaboration_message(room_id,sender_id,request_id,content,invite_squads) VALUES($1,$2,$3,$4,coalesce($5::uuid[],'{}')) RETURNING id`, id, m.UserID, key, body.Content, body.Squads).Scan(&message)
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
					_, err = tx.Exec(ctx, `INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2)`, message, agent)
				}
			}
			if err == nil {
				err = h.queueSquadLeaders(ctx, tx, m, id, message, squadLeaders)
			}
			if err == nil && namesRoomWork(body.Content) {
				_, err = tx.Exec(ctx, `INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING`, message)
			}
			if err == nil && body.FirstAgent != "" {
				err = h.dispatchRoomMentions(ctx, tx, m, id, message, body.Content, nil, parseUUID(body.FirstAgent))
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
