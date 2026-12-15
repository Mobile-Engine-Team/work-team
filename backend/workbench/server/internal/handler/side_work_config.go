package handler

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func sideWorkConfig(kind string) bool {
	switch kind {
	case "agent-directory", "squad-directory", "agent-config", "squad-config":
		return true
	default:
		return false
	}
}

func (h *Handler) sideWorkConfigurationInput(ctx context.Context, m db.Member, kind string, id pgtype.UUID) (string, error) {
	switch kind {
	case "agent-directory", "squad-directory":
		if id != m.WorkspaceID || (kind == "squad-directory" && !roleAllowed(m.Role, "owner", "admin")) {
			return "", pgx.ErrNoRows
		}
		// Directory advice starts from team metadata. The focused object's
		// configuration is only loaded on its own detail page.
		var name string
		err := h.DB.QueryRow(ctx, "SELECT name FROM workspace WHERE id=$1", id).Scan(&name)
		label := "智能体目录"
		if kind == "squad-directory" {
			label = "智能体小队配置"
		}
		return fmt.Sprintf("团队：%s\n配置焦点：%s", name, label), err
	case "agent-config":
		agent, err := h.Queries.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: id, WorkspaceID: m.WorkspaceID})
		if err != nil {
			return "", err
		}
		allowed := roleAllowed(m.Role, "owner", "admin")
		if agent.PermissionMode == "private" {
			allowed = agent.OwnerID == m.UserID
		}
		if !allowed || agent.ArchivedAt.Valid {
			return "", pgx.ErrNoRows
		}
		return fmt.Sprintf("智能体：%s\n描述：%s\n当前指令：%s", agent.Name, agent.Description, agent.Instructions), nil
	case "squad-config":
		squad, err := h.Queries.GetSquadInWorkspace(ctx, db.GetSquadInWorkspaceParams{ID: id, WorkspaceID: m.WorkspaceID})
		if err != nil {
			return "", err
		}
		if squad.WorkspaceID != m.WorkspaceID || squad.ArchivedAt.Valid || !canManageSquad(m, squad) {
			return "", pgx.ErrNoRows
		}
		return fmt.Sprintf("智能体小队：%s\n描述：%s\n当前指令：%s", squad.Name, squad.Description, squad.Instructions), nil
	default:
		return "", pgx.ErrNoRows
	}
}

type sideWorkSource struct {
	ID    pgtype.UUID `json:"id"`
	Title string      `json:"title"`
}

func (h *Handler) sideWorkSourceRooms(ctx context.Context, m db.Member, ids []pgtype.UUID) ([]sideWorkSource, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := h.DB.Query(ctx, `SELECT r.id,r.title`+visibleRoom+` AND r.kind='group' AND r.id=ANY($3::uuid[]) ORDER BY r.title,r.id`,
		m.WorkspaceID, m.UserID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var sources []sideWorkSource
	for rows.Next() {
		var source sideWorkSource
		if err := rows.Scan(&source.ID, &source.Title); err != nil {
			return nil, err
		}
		sources = append(sources, source)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(ids) != len(sources) {
		return nil, pgx.ErrNoRows
	}
	return sources, nil
}
