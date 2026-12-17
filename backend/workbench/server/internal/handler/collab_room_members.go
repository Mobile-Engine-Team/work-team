package handler

import (
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"net/http"
	"strings"
)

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
		UndoMember      string `json:"undo_member"`
		UndoAgent       string `json:"undo_agent"`
		InviteMember    string `json:"invite_member"`
		InviteAgent     string `json:"invite_agent"`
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
	// An additive invite is available to every current group participant.
	// Never accept a roster replacement or a settings change on this path.
	undo := req.UndoMember != "" || req.UndoAgent != ""
	if undo && (req.UndoMember != "" && req.UndoAgent != "" || req.InviteMember != "" || req.InviteAgent != "") {
		writeError(w, 422, "每次仅能移出一位误拉成员")
		return
	}
	inviteOnly := undo || req.InviteMember != "" || req.InviteAgent != ""
	if inviteOnly {
		if req.InviteMember != "" && req.InviteAgent != "" || req.Leave || req.NewProject != "" || req.Project != "" || req.Title != "" || req.Members != nil || req.AddAgents != nil || req.RemoveAgents != nil || req.RemoveWorkHosts != nil {
			writeError(w, 422, "邀请不能同时修改会话设置或移除成员")
			return
		}
		if req.InviteAgent != "" {
			req.AddAgents = []string{req.InviteAgent}
		}
	}
	if req.Leave {
		h.leaveRoom(w, r, m.WorkspaceID, m.UserID, m.ID, id)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if (!inviteOnly && req.Title == "") || len([]rune(req.Title)) > 100 || len(req.Members) > 100 || len(req.AddAgents)+len(req.RemoveAgents) > 100 {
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
	if _, err = tx.Exec(ctx, `SELECT set_config('workbench.inviter',$1,true)`, uuidToString(m.ID)); err != nil {
		roomError(w, err)
		return
	}
	var revision int
	var kind string
	var project pgtype.UUID
	if inviteOnly {
		err = tx.QueryRow(ctx, "SELECT r.revision,r.kind,r.title,r.project_id"+visibleRoom+" AND r.id=$3 AND r.kind='group' AND m.role<>'guest' FOR UPDATE OF r,p,m", m.WorkspaceID, m.UserID, id).Scan(&revision, &kind, &req.Title, &project)
	} else {
		err = tx.QueryRow(ctx, "SELECT r.revision,r.kind"+visibleRoom+" AND r.id=$3 AND (r.owner_id=$2 OR (r.kind='group' AND m.role IN ('owner','admin'))) FOR UPDATE OF r,m", m.WorkspaceID, m.UserID, id).Scan(&revision, &kind)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if req.Revision != revision {
		writeError(w, 409, "会话成员或归属已更新")
		return
	}
	if undo {
		raw := req.UndoMember
		if raw == "" {
			raw = req.UndoAgent
		}
		target, valid := parseUUIDOrBadRequest(w, raw, "participant")
		if !valid {
			return
		}
		var allowed bool
		err = tx.QueryRow(ctx, `SELECT $3::uuid IN (SELECT room_removable($1,$2))`, id, m.ID, target).Scan(&allowed)
		if err != nil || !allowed {
			writeError(w, 403, "仅管理员或 24 小时内的邀请人可移出误拉成员")
			return
		}
		if req.UndoAgent != "" {
			req.RemoveAgents = []string{raw}
		} else {
			var removed pgtype.UUID
			err = tx.QueryRow(ctx, `SELECT p.member_id FROM collaboration_participant p JOIN member me ON me.id=p.member_id WHERE p.room_id=$1 AND me.user_id=$2 AND me.id<>$3 FOR UPDATE OF p`, id, target, m.ID).Scan(&removed)
			if err == nil {
				_, err = tx.Exec(ctx, `DELETE FROM collaboration_room_work_host WHERE room_id=$1 AND member_id=$2`, id, removed)
			}
			if err == nil {
				_, err = tx.Exec(ctx, `DELETE FROM collaboration_participant WHERE room_id=$1 AND member_id=$2`, id, removed)
			}
			if err == nil {
				_, err = tx.Exec(ctx, `UPDATE collaboration_room SET owner_id=$3 WHERE id=$1 AND owner_id=$2`, id, target, m.UserID)
			}
			if err == nil {
				_, err = tx.Exec(ctx, `DELETE FROM collaboration_room_agent ra USING agent a WHERE ra.room_id=$1 AND ra.agent_id=a.id AND a.system_key='mobilework' AND NOT EXISTS(SELECT FROM collaboration_room_work_host WHERE room_id=$1)`, id)
			}
			if err != nil {
				roomError(w, err)
				return
			}
		}
	}
	if !undo && !roleAllowed(m.Role, "owner", "admin") && (req.Members != nil || len(req.RemoveAgents)+len(req.RemoveWorkHosts) > 0) {
		writeError(w, 403, "请使用移出误拉成员操作")
		return
	}
	if req.InviteMember != "" {
		userID, ok := parseUUIDOrBadRequest(w, req.InviteMember, "member")
		if !ok {
			return
		}
		tag, err := tx.Exec(ctx, `INSERT INTO collaboration_participant(room_id,member_id) SELECT $1,id FROM member WHERE workspace_id=$2 AND user_id=$3 AND role<>'guest' ON CONFLICT DO NOTHING`, id, m.WorkspaceID, userID)
		if err != nil || tag.RowsAffected() != 1 {
			writeError(w, 409, "成员不可用或已在群中，请刷新后重试")
			return
		}
	}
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
			if builtin && undo {
				writeError(w, 422, "请按成员管理 Work 助手")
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
			if builtin && inviteOnly {
				writeError(w, 422, "请使用带入我的 Work 助手")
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
