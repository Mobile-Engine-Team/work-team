package handler

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/auth"
)

type workspaceLink struct {
	ID       string    `json:"id"`
	Token    string    `json:"token"`
	Code     string    `json:"code"`
	Enabled  bool      `json:"enabled"`
	Expires  time.Time `json:"expires_at"`
	MaxUses  int       `json:"max_uses"`
	UseCount int       `json:"use_count"`
}

func joinProof(id string) string {
	mac := hmac.New(sha256.New, auth.JWTSecret())
	mac.Write([]byte("mobilework/workspace-join/v1/" + id))
	return id + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func inviteCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	var raw [5]byte
	_, _ = rand.Read(raw[:])
	out := make([]rune, 8)
	for i := range out {
		out[i] = rune(alphabet[int(raw[i%len(raw)])%len(alphabet)])
	}
	// Mix in a counter-ish nibble so concurrent creates rarely collide.
	var n uint16
	_ = binary.Read(rand.Reader, binary.LittleEndian, &n)
	out[6] = rune(alphabet[int(n)%len(alphabet)])
	out[7] = rune(alphabet[int(n>>8)%len(alphabet)])
	return string(out)
}

func normalizeInviteCode(code string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(code) {
		if unicode.IsSpace(r) || r == '-' {
			continue
		}
		b.WriteRune(unicode.ToUpper(r))
	}
	return b.String()
}

func (h *Handler) WorkspaceLinks(w http.ResponseWriter, r *http.Request) {
	m, ok := h.requireWorkspaceRole(w, r, h.resolveWorkspaceID(r), "工作区不可用", "owner", "admin")
	if !ok {
		return
	}
	ctx := r.Context()
	switch r.Method {
	case "GET":
		rows, err := h.DB.Query(ctx, `SELECT id,coalesce(code,''),enabled,expires_at,max_uses,use_count FROM workspace_join_link WHERE workspace_id=$1 ORDER BY created_at DESC`, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		defer rows.Close()
		out := []workspaceLink{}
		for rows.Next() {
			var link workspaceLink
			if err := rows.Scan(&link.ID, &link.Code, &link.Enabled, &link.Expires, &link.MaxUses, &link.UseCount); err != nil {
				roomError(w, err)
				return
			}
			link.Token = joinProof(link.ID)
			out = append(out, link)
		}
		if err := rows.Err(); err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, out)
	case "POST":
		var body struct {
			Days    *int `json:"days"`
			MaxUses *int `json:"max_uses"`
		}
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if len(strings.TrimSpace(string(raw))) > 0 {
			_ = json.Unmarshal(raw, &body)
		}
		days := 7
		if body.Days != nil {
			days = *body.Days
		}
		if days < 1 || days > 90 {
			writeError(w, 422, "有效期需在 1–90 天")
			return
		}
		maxUses := 0
		if body.MaxUses != nil {
			maxUses = *body.MaxUses
		}
		if maxUses < 0 || maxUses > 10000 {
			writeError(w, 422, "使用次数上限无效")
			return
		}
		var link workspaceLink
		for attempt := 0; attempt < 8; attempt++ {
			code := inviteCode()
			err := h.DB.QueryRow(ctx, `INSERT INTO workspace_join_link(workspace_id,issuer_id,code,max_uses,expires_at)
				VALUES($1,$2,$3,$4,now()+make_interval(days => $5))
				RETURNING id,coalesce(code,''),enabled,expires_at,max_uses,use_count`, m.WorkspaceID, m.UserID, code, maxUses, days).
				Scan(&link.ID, &link.Code, &link.Enabled, &link.Expires, &link.MaxUses, &link.UseCount)
			if err == nil {
				link.Token = joinProof(link.ID)
				writeJSON(w, 201, link)
				return
			}
			if !strings.Contains(strings.ToLower(err.Error()), "workspace_join_link_code") {
				roomError(w, err)
				return
			}
		}
		writeError(w, 503, "无法生成邀请码，请重试")
	default:
		id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "link")
		if !ok {
			return
		}
		var removed string
		var err error
		if r.Method == "DELETE" {
			err = h.DB.QueryRow(ctx, `DELETE FROM workspace_join_link WHERE id=$1 AND workspace_id=$2 RETURNING id`, id, m.WorkspaceID).Scan(&removed)
		} else {
			var body struct {
				Enabled *bool   `json:"enabled"`
				Refresh *bool   `json:"refresh"`
				Days    *int    `json:"days"`
				MaxUses *int    `json:"max_uses"`
			}
			if !decodePlan(w, r, &body) {
				return
			}
			if body.Refresh != nil && *body.Refresh {
				days := 7
				if body.Days != nil {
					days = *body.Days
				}
				if days < 1 || days > 90 {
					writeError(w, 422, "有效期需在 1–90 天")
					return
				}
				maxUses := 0
				if body.MaxUses != nil {
					maxUses = *body.MaxUses
				}
				var link workspaceLink
				for attempt := 0; attempt < 8; attempt++ {
					code := inviteCode()
					err = h.DB.QueryRow(ctx, `UPDATE workspace_join_link SET code=$3, enabled=true, use_count=0, max_uses=$4,
						expires_at=now()+make_interval(days => $5)
						WHERE id=$1 AND workspace_id=$2
						RETURNING id,coalesce(code,''),enabled,expires_at,max_uses,use_count`, id, m.WorkspaceID, code, maxUses, days).
						Scan(&link.ID, &link.Code, &link.Enabled, &link.Expires, &link.MaxUses, &link.UseCount)
					if err == nil {
						link.Token = joinProof(link.ID)
						writeJSON(w, 200, link)
						return
					}
					if !strings.Contains(strings.ToLower(err.Error()), "workspace_join_link_code") {
						roomError(w, err)
						return
					}
				}
				writeError(w, 503, "无法刷新邀请码，请重试")
				return
			}
			if body.Enabled == nil {
				writeError(w, 422, "缺少链接状态")
				return
			}
			err = h.DB.QueryRow(ctx, `UPDATE workspace_join_link SET enabled=$3 WHERE id=$1 AND workspace_id=$2 RETURNING id`, id, m.WorkspaceID, *body.Enabled).Scan(&removed)
		}
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, map[string]string{"id": removed})
	}
}

func (h *Handler) JoinWorkspaceLink(w http.ResponseWriter, r *http.Request) {
	uid, ok := requireUserID(w, r)
	if !ok {
		return
	}
	var body struct {
		Token  string
		Code   string
		Accept bool
	}
	if !decodePlan(w, r, &body) {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)

	var linkID, ws, slug, name string
	var member bool
	var maxUses, useCount int
	code := normalizeInviteCode(body.Code)
	if code != "" {
		err = tx.QueryRow(ctx, `SELECT l.id::text,w.id::text,w.slug,w.name,
			EXISTS(SELECT 1 FROM member WHERE user_id=$2 AND workspace_id=w.id),l.max_uses,l.use_count
			FROM workspace_join_link l JOIN workspace w ON w.id=l.workspace_id
			WHERE lower(l.code)=lower($1) AND l.enabled AND l.expires_at>now() FOR UPDATE OF l,w`, code, uid).
			Scan(&linkID, &ws, &slug, &name, &member, &maxUses, &useCount)
	} else {
		id, _, ok := strings.Cut(body.Token, ".")
		if !ok || len(id) != 36 || !hmac.Equal([]byte(joinProof(id)), []byte(body.Token)) {
			writeError(w, 404, "邀请不可用")
			return
		}
		err = tx.QueryRow(ctx, `SELECT l.id::text,w.id::text,w.slug,w.name,
			EXISTS(SELECT 1 FROM member WHERE user_id=$2 AND workspace_id=w.id),l.max_uses,l.use_count
			FROM workspace_join_link l JOIN workspace w ON w.id=l.workspace_id
			WHERE l.id=$1 AND l.enabled AND l.expires_at>now() FOR UPDATE OF l,w`, id, uid).
			Scan(&linkID, &ws, &slug, &name, &member, &maxUses, &useCount)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "邀请不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if body.Accept && !member {
		if maxUses > 0 && useCount >= maxUses {
			writeError(w, 410, "邀请码已达使用上限")
			return
		}
		_, err = tx.Exec(ctx, `INSERT INTO member(user_id,workspace_id,role) VALUES($1,$2,'member') ON CONFLICT(workspace_id,user_id) DO NOTHING`, uid, ws)
		if err != nil {
			roomError(w, err)
			return
		}
		_, err = tx.Exec(ctx, `UPDATE workspace_join_link SET use_count=use_count+1 WHERE id=$1::uuid`, linkID)
		if err != nil {
			roomError(w, err)
			return
		}
		member = true
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"id": ws, "slug": slug, "name": name, "member": member})
}
