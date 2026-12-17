package handler

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/orchestrator"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func sideWorkMayReadGroups(kind string) bool {
	return sideWorkConfig(kind) || kind == "issue" || kind == "archived-issue" || kind == "room" || kind == "blueprint"
}

func sideWorkSearchTerms(prompt string) []string {
	return orchestrator.ExtractQueryTerms(prompt)
}

func (h *Handler) sideWorkRelatedContext(ctx context.Context, m db.Member, prompt string, currentRoom, explicitRoom pgtype.UUID) (string, []pgtype.UUID, error) {
	terms := sideWorkSearchTerms(prompt)
	if len(terms) == 0 {
		return "", nil, nil
	}
	rows, err := h.DB.Query(ctx, `WITH permitted AS (
		SELECT r.id,r.title`+visibleRoom+` AND r.kind='group'
		AND r.id IS DISTINCT FROM $4 AND r.id IS DISTINCT FROM $5
	), candidates AS (
		SELECT r.id AS room_id,r.title,msg.content,msg.created_at AS updated_at,msg.id AS item_id
		FROM permitted r JOIN collaboration_message msg ON msg.room_id=r.id WHERE msg.content<>''
		UNION ALL
		SELECT NULL::uuid,i.title,'任务 #'||i.number||' · '||i.status||E'\n'||left(coalesce(i.description,''),1200),i.updated_at,i.id
		FROM issue i WHERE i.workspace_id=$1
		UNION ALL
		SELECT NULL::uuid,p.title,'项目 · '||p.status||E'\n'||left(coalesce(p.description,''),1200),p.updated_at,p.id
		FROM project p WHERE p.workspace_id=$1
	), scored AS (
		SELECT c.room_id,c.item_id,left(c.title,100) AS title,left(c.content,1000) AS content,c.updated_at,
			score.relevance
		FROM candidates c CROSS JOIN LATERAL (
			SELECT sum(CASE
				WHEN strpos(lower(c.title),term)>0 THEN 3
				WHEN strpos(lower(c.content),term)>0 THEN 2
				ELSE 0 END) AS relevance
			FROM unnest($3::text[]) AS q(term)
		) score WHERE score.relevance>0
                -- One coincidental two-character overlap must not pull private
                -- chat into an unrelated long question or taint its history.
                AND (c.room_id IS NULL OR cardinality($3::text[])=1 OR score.relevance>=4
                     OR EXISTS(SELECT 1 FROM unnest($3::text[]) AS q(term)
                       WHERE length(term)>=3 AND (strpos(lower(c.title),term)>0 OR strpos(lower(c.content),term)>0)))
	)
	SELECT room_id,item_id,title,content,updated_at,relevance FROM scored
	ORDER BY relevance DESC,updated_at DESC,item_id LIMIT 36`, m.WorkspaceID, m.UserID, terms, currentRoom, explicitRoom)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()

	candidates := make([]orchestrator.ContextCandidate, 0, 36)
	roomMap := make(map[string]pgtype.UUID)
	for rows.Next() {
		var room, itemID pgtype.UUID
		var title, content string
		var updatedAt time.Time
		var relevance float64
		if err := rows.Scan(&room, &itemID, &title, &content, &updatedAt, &relevance); err != nil {
			return "", nil, err
		}
		scope := "团队公开"
		sourceKey := "public:" + title
		if room.Valid {
			scope = "私密群聊"
			sourceKey = "room:" + uuidToString(room)
			roomMap[uuidToString(itemID)] = room
		}
		candidates = append(candidates, orchestrator.ContextCandidate{
			ID:        uuidToString(itemID),
			SourceKey: sourceKey,
			Scope:     scope,
			Title:     title,
			Content:   content,
			UpdatedAt: updatedAt,
			BaseScore: relevance,
		})
	}
	if err := rows.Err(); err != nil {
		return "", nil, err
	}

	ranked := orchestrator.RankContextCandidates(candidates, time.Now(), 9, 3)
	var material strings.Builder
	var ids []pgtype.UUID
	for _, item := range ranked {
		if room, ok := roomMap[item.ID]; ok && !slices.Contains(ids, room) {
			ids = append(ids, room)
		}
		fmt.Fprintf(&material, "\n[%s · %s]\n%s\n", item.Scope, item.Title, item.Content)
	}
	return material.String(), ids, nil
}
