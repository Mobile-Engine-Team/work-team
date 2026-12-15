package handler

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type workPatrolPolicy struct {
	Enabled bool `json:"enabled"`
	Help    bool `json:"help"`
	Sync    bool `json:"sync"`
	Digest  bool `json:"digest"`
}

func (h *Handler) WorkPatrolPolicy(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	policy := workPatrolPolicy{Help: true, Sync: true, Digest: true}
	if r.Method == http.MethodGet {
		err := h.DB.QueryRow(ctx, `SELECT enabled,help,sync,digest FROM work_patrol_policy WHERE workspace_id=$1`, m.WorkspaceID).
			Scan(&policy.Enabled, &policy.Help, &policy.Sync, &policy.Digest)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			roomError(w, err)
			return
		}
	} else {
		if m.Role != "owner" && m.Role != "admin" {
			writeError(w, http.StatusForbidden, "只有团队所有者或管理员可管理 Work 巡检")
			return
		}
		var changes struct {
			Enabled *bool `json:"enabled"`
			Help    *bool `json:"help"`
			Sync    *bool `json:"sync"`
			Digest  *bool `json:"digest"`
		}
		if !decodePlan(w, r, &changes) {
			return
		}
		err := h.DB.QueryRow(ctx, `INSERT INTO work_patrol_policy(workspace_id,enabled,help,sync,digest)
			SELECT workspace_id,coalesce($2,false),coalesce($3,true),coalesce($4,true),coalesce($5,true)
			FROM member WHERE id=$6 AND workspace_id=$1 AND role IN ('owner','admin') FOR SHARE
			ON CONFLICT (workspace_id) DO UPDATE SET
			enabled=coalesce($2,work_patrol_policy.enabled), help=coalesce($3,work_patrol_policy.help),
			sync=coalesce($4,work_patrol_policy.sync), digest=coalesce($5,work_patrol_policy.digest)
			RETURNING enabled,help,sync,digest`, m.WorkspaceID, changes.Enabled, changes.Help, changes.Sync, changes.Digest, m.ID).
			Scan(&policy.Enabled, &policy.Help, &policy.Sync, &policy.Digest)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, policy)
}

func (h *Handler) WorkPatrolMute(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := chi.URLParam(r, "kind")
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "scope")
	if !ok {
		return
	}
	ctx := r.Context()
	if (kind != "room" && kind != "issue") || !h.responseScopeVisible(ctx, m, kind, id) {
		writeError(w, http.StatusNotFound, "会话或任务不可用")
		return
	}
	var muted bool
	if r.Method == http.MethodPut {
		var body struct {
			Muted *bool `json:"muted"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		if body.Muted == nil {
			writeError(w, http.StatusUnprocessableEntity, "请选择是否静音")
			return
		}
		muted = *body.Muted
		var err error
		if muted {
			_, err = h.DB.Exec(ctx, `INSERT INTO work_patrol_mute VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, m.WorkspaceID, kind, id)
		} else {
			_, err = h.DB.Exec(ctx, `DELETE FROM work_patrol_mute WHERE workspace_id=$1 AND scope_kind=$2 AND scope_id=$3`, m.WorkspaceID, kind, id)
		}
		if err != nil {
			roomError(w, err)
			return
		}
	} else if err := h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM work_patrol_mute WHERE workspace_id=$1 AND scope_kind=$2 AND scope_id=$3)`, m.WorkspaceID, kind, id).Scan(&muted); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"muted": muted})
}
