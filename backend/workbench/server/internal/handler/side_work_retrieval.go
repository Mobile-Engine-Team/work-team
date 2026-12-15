package handler

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func sideWorkMayReadGroups(kind string) bool {
	return sideWorkConfig(kind) || kind == "issue" || kind == "archived-issue" || kind == "room" || kind == "blueprint"
}

// Keep Latin identifiers intact and use overlapping three-character terms
// for Han text, which generally has no whitespace between words.
func sideWorkSearchTerms(prompt string) []string {
	var terms []string
	seen := make(map[string]bool)
	add := func(term string) {
		if len(terms) < 48 && !seen[term] {
			seen[term] = true
			terms = append(terms, term)
		}
	}
	for _, word := range strings.FieldsFunc(strings.ToLower(prompt), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '_' && r != '-'
	}) {
		for len(word) > 0 {
			first, _ := utf8.DecodeRuneInString(word)
			han := unicode.Is(unicode.Han, first)
			end := strings.IndexFunc(word, func(r rune) bool { return unicode.Is(unicode.Han, r) != han })
			if end < 0 {
				end = len(word)
			}
			chunk := []rune(word[:end])
			if han {
				for i := 0; i+3 <= len(chunk) && len(terms) < 48; i++ {
					add(string(chunk[i : i+3]))
				}
			} else if len(chunk) >= 3 && len(chunk) <= 80 {
				add(string(chunk))
			}
			word = word[end:]
		}
		if len(terms) == 48 {
			break
		}
	}
	return terms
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
		SELECT r.id AS room_id,r.title,msg.content,msg.created_at,msg.id AS message_id
		FROM permitted r JOIN collaboration_message msg ON msg.room_id=r.id WHERE msg.content<>''
		UNION ALL
		SELECT NULL::uuid,i.title,'任务 #'||i.number||' · '||i.status||E'\n'||left(coalesce(i.description,''),1200),i.updated_at,i.id
		FROM issue i WHERE i.workspace_id=$1
		UNION ALL
		SELECT NULL::uuid,p.title,'项目 · '||p.status||E'\n'||left(coalesce(p.description,''),1200),p.updated_at,p.id
		FROM project p WHERE p.workspace_id=$1
	), ranked AS (
		SELECT c.*,score.relevance,
			row_number() OVER (PARTITION BY c.room_id ORDER BY score.relevance DESC,c.created_at DESC,c.message_id) AS source_rank
		FROM candidates c CROSS JOIN LATERAL (
			SELECT sum(CASE WHEN strpos(lower(c.content),term)>0 THEN 2
				WHEN strpos(lower(c.title),term)>0 THEN 1 ELSE 0 END) AS relevance
			FROM unnest($3::text[]) AS q(term)
		) score WHERE score.relevance>0
	)
	SELECT room_id,left(title,100),left(content,850) FROM ranked
	WHERE source_rank<=3
	ORDER BY relevance DESC,created_at DESC,message_id LIMIT 9`, m.WorkspaceID, m.UserID, terms, currentRoom, explicitRoom)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	var material strings.Builder
	var ids []pgtype.UUID
	for rows.Next() {
		var room pgtype.UUID
		var title, content string
		if err := rows.Scan(&room, &title, &content); err != nil {
			return "", nil, err
		}
		scope := "团队公开"
		if room.Valid {
			scope = "私密群聊"
			if !slices.Contains(ids, room) {
				ids = append(ids, room)
			}
		}
		fmt.Fprintf(&material, "\n[%s · %s]\n%s\n", scope, title, content)
	}
	return material.String(), ids, rows.Err()
}
