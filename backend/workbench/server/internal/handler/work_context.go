package handler

import (
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"unicode/utf8"
)

func (h *Handler) workConversationContext(ctx context.Context, m db.Member, conversation, projectID, currentID string, corpus workbench.Corpus, base *workbench.Result) (string, string, *workbench.Result, error) {
	// Keep the opening goal and the latest sixteen turns. Exclude messages
	// after this request, including concurrent requests in another window.
	rows, err := h.DB.Query(ctx, `WITH candidates AS (
	 SELECT msg.id,msg.prompt,msg.result,msg.created_at,
	 row_number() OVER(ORDER BY msg.created_at,msg.id) AS first_turn,
	 row_number() OVER(ORDER BY msg.created_at DESC,msg.id DESC) AS latest_turn
	 FROM workbench_message msg
	 WHERE msg.conversation_id=$1 AND msg.workspace_id=$2 AND msg.owner_id=$3
	 AND msg.status='completed' AND msg.scope_project_id IS NOT DISTINCT FROM nullif($4,'')::uuid
	 AND (msg.created_at,msg.id)<(SELECT created_at,id FROM workbench_message WHERE id=$5)
	) SELECT prompt,result,coalesce((SELECT jsonb_agg(jsonb_build_object('filename',filename,'bytes',encode(substring(content FROM 1 FOR 4096),'base64')) ORDER BY position) FROM workbench_input_file WHERE message_id=c.id),'[]')
	FROM candidates c WHERE first_turn<=2 OR latest_turn<=16 ORDER BY created_at,id`, conversation, m.WorkspaceID, m.UserID, projectID, currentID)
	if err != nil {
		return "", "", base, err
	}
	defer rows.Close()
	turns := []workbench.ContextTurn{}
	explicitBase := base != nil
	for rows.Next() {
		var question string
		var raw, filesRaw []byte
		if err := rows.Scan(&question, &raw, &filesRaw); err != nil {
			return "", "", base, err
		}
		previous := benchDecodeResult(raw)
		if previous == nil || !benchVisible(previous, corpus) {
			continue
		}
		kind := "chat"
		if previous.Markdown == "" && previous.Action == "" {
			kind = "workspace_view"
			if !explicitBase {
				base = previous
			}
		}
		var files []workInput
		_ = json.Unmarshal(filesRaw, &files)
		for i := range files {
			// PostgreSQL slices bytea by bytes; repair a cut UTF-8 suffix only.
			for n := 0; n < 3 && len(files[i].Bytes) > 0 && !utf8.Valid(files[i].Bytes); n++ {
				files[i].Bytes = files[i].Bytes[:len(files[i].Bytes)-1]
			}
		}
		turns = append(turns, workbench.ContextTurn{Question: question, Answer: workbench.ContextAnswer(previous), Kind: kind, Title: previous.View.Title, Attachments: inputContext(files)})
	}
	if err := rows.Err(); err != nil {
		return "", "", base, err
	}
	return workbench.ConversationContext(turns, false), workbench.ConversationContext(turns, true), base, nil
}
