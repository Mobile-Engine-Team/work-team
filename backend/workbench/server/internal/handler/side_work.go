package handler

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"os"
	"strings"
	"time"
	"unicode/utf8"
)

func mockWork() bool { return os.Getenv("MOBILEWORK_WORK_ADAPTER") == "mock" }

func (h *Handler) workspaceWorkModel(ctx context.Context, workspaceID string) string {
	var model string
	_ = h.DB.QueryRow(ctx, `SELECT coalesce(a.model,'') FROM workspace_work w JOIN agent a ON a.id=w.id WHERE w.workspace_id=$1`, workspaceID).Scan(&model)
	return model
}

func (h *Handler) workText(ctx context.Context, workspaceID, instructions, input, prompt string) (string, error) {
	// All tool-enabled entry points share capabilities and the editable team role.
	var role string
	if err := h.DB.QueryRow(ctx, `SELECT coalesce(context,'') FROM workspace WHERE id=$1`, workspaceID).Scan(&role); err != nil {
		return "", err
	}
	instructions = personalWorkInstructions + "\n" + instructions + "\n" + workteamCLIHint
	if strings.TrimSpace(role) != "" {
		instructions += "\n团队全局角色定义与协作约定：\n" + role
	}
	if onlineWork() {
		return h.dispatchWork(ctx, workspaceID, "text", instructions, input, prompt)
	}
	if mockWork() {
		if strings.Contains(prompt, "【模拟失败】") {
			return "", errors.New("Mock 运行失败")
		}
		contextText := []rune(input)
		if len(contextText) > 500 {
			contextText = contextText[len(contextText)-500:]
		}
		return "【Mock】已读取可见上下文：\n" + string(contextText) + "\n\n本次问题：" + prompt, nil
	}
	return mobilework.Run(ctx, instructions, input, prompt, h.workspaceWorkModel(ctx, workspaceID))
}

func (h *Handler) workAnswer(ctx context.Context, workspaceID, instructions, input, prompt string) (string, error) {
	if onlineWork() {
		return h.dispatchWork(ctx, workspaceID, "answer", instructions, input, prompt)
	}
	if mockWork() {
		return h.workText(ctx, workspaceID, instructions, input, prompt)
	}
	return mobilework.Answer(ctx, instructions, input, prompt, h.workspaceWorkModel(ctx, workspaceID))
}

func (h *Handler) workTextForMember(ctx context.Context, m db.Member, instructions, input, prompt string) (string, error) {
	return h.workText(h.withWorkCLICreds(ctx, m), uuidToString(m.WorkspaceID), instructions, input, prompt)
}

func (h *Handler) workAnswerForMember(ctx context.Context, m db.Member, instructions, input, prompt string) (string, error) {
	return h.workAnswer(h.withWorkCLICreds(ctx, m), uuidToString(m.WorkspaceID), instructions, input, prompt)
}

func (h *Handler) workTextForSession(ctx context.Context, m db.Member, sessionKey, instructions, input, prompt string) (string, error) {
	return h.workText(h.withWorkCLICreds(ctx, m, sessionKey), uuidToString(m.WorkspaceID), instructions, input, prompt)
}

func (h *Handler) workAnswerForSession(ctx context.Context, m db.Member, sessionKey, instructions, input, prompt string) (string, error) {
	return h.workAnswer(h.withWorkCLICreds(ctx, m, sessionKey), uuidToString(m.WorkspaceID), instructions, input, prompt)
}
func (h *Handler) scopedWorkInput(ctx context.Context, m db.Member, kind string, id pgtype.UUID) (string, error) {
	var input string
	if kind == "room" {
		return h.roomRecentContext(ctx, m, id, "")
	}

	if kind == "workbench" {
		// Work conversations are visible only to their owner, even within a team.
		var title string
		err := h.DB.QueryRow(ctx, `SELECT title FROM workbench_conversation WHERE workspace_id=$1 AND owner_id=$2 AND id=$3`, m.WorkspaceID, m.UserID, id).Scan(&title)
		if err != nil {
			return "", err
		}
		corpus, err := workbench.Load(ctx, h.DB, uuidToString(m.WorkspaceID), time.Now())
		if err != nil {
			return "", err
		}
		rows, err := h.DB.Query(ctx, `SELECT prompt,result FROM (SELECT id,prompt,result,created_at FROM workbench_message WHERE conversation_id=$1 AND workspace_id=$2 AND owner_id=$3 AND status='completed' ORDER BY created_at DESC,id DESC) recent ORDER BY created_at,id`, id, m.WorkspaceID, m.UserID)
		if err != nil {
			return "", err
		}
		defer rows.Close()
		turns := []workbench.ContextTurn{}
		for rows.Next() {
			var prompt string
			var raw []byte
			if err := rows.Scan(&prompt, &raw); err != nil {
				return "", err
			}
			result := benchDecodeResult(raw)
			if result == nil || !benchVisible(result, corpus) {
				continue
			}
			turns = append(turns, workbench.ContextTurn{Question: prompt, Answer: workbench.ContextAnswer(result)})
		}
		return title + "\n" + workbench.ConversationContext(turns, false), rows.Err()
	}
	if kind == "agent-chat" {
		return h.privateChatContext(ctx, m, id, "")
	}
	if kind == "blueprint" {
		err := h.DB.QueryRow(ctx, `SELECT p.title || E'\n' || coalesce(p.description,'') || E'\n蓝图草稿：' || coalesce((SELECT to_jsonb(d)::text FROM project_blueprint_draft d WHERE d.project_id=p.id),'尚未创建草稿') FROM project p WHERE p.workspace_id=$1 AND p.id=$2`, m.WorkspaceID, id).Scan(&input)
		return input, err
	}

	if kind == "archived-issue" {
		err := h.DB.QueryRow(ctx, `SELECT i.title||E'\n'||coalesce(i.description,'') FROM archived_issue i JOIN member m ON m.workspace_id=i.workspace_id
			WHERE i.workspace_id=$1 AND m.user_id=$2 AND i.id=$3`, m.WorkspaceID, m.UserID, id).Scan(&input)
		return input, err
	}
	err := h.DB.QueryRow(ctx, `SELECT i.title||E'\n'||coalesce(i.description,'')||E'\n状态：'||i.status||E'\n最近动态：'||coalesce((SELECT string_agg(recent.content,E'\n' ORDER BY recent.created_at,recent.id) FROM (SELECT id,created_at,content FROM comment WHERE issue_id=i.id AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 16) recent),'') FROM issue i JOIN member m ON m.workspace_id=i.workspace_id
		WHERE i.workspace_id=$1 AND m.user_id=$2 AND i.id=$3`, m.WorkspaceID, m.UserID, id).Scan(&input)
	return input, err
}

// Temporary attachments are used for this answer only. Keep binary files out of
// the text model and bound how much text any one attachment can contribute.
func sideFileContext(files []workInput) string {
	var input strings.Builder
	for _, file := range files {
		fmt.Fprintf(&input, "\n附件 %s（%d 字节）", file.Filename, len(file.Bytes))
		if utf8.Valid(file.Bytes) && bytes.IndexByte(file.Bytes, 0) < 0 && strings.HasPrefix(http.DetectContentType(file.Bytes), "text/") {
			content := []rune(string(file.Bytes))
			if len(content) > 4000 {
				content = content[:4000]
			}
			fmt.Fprintf(&input, "：\n%s", string(content))
		}
	}
	return input.String()
}

func (h *Handler) SideWork(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var body struct {
		Kind, ID, Prompt, Permission string
		ProjectID                    string `json:"project_id"`
		Files                        []workInput
		History                      []struct{ Question, Answer string }
	}
	if !decodeWithFiles(w, r, &body) || !validWorkInputs(w, body.Files) {
		return
	}
	body.Prompt = strings.TrimSpace(body.Prompt)
	if (body.Kind != "blueprint" && body.Kind != "room" && body.Kind != "issue" && body.Kind != "archived-issue" && body.Kind != "agent-chat" && body.Kind != "workbench") || (body.Prompt == "" && len(body.Files) == 0) || (body.Permission != "" && body.Permission != "default" && body.Permission != "full") || len([]rune(body.Prompt)) > 8000 || len(body.History) > 128 {
		writeError(w, 422, "无效的问题或上下文")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, body.ID, "source")
	if !ok {
		return
	}
	var projectID pgtype.UUID
	if body.ProjectID != "" {
		projectID, ok = parseUUIDOrBadRequest(w, body.ProjectID, "project_id")
		if !ok {
			return
		}
	}
	chatAllowed := func() bool {
		if body.Kind != "agent-chat" {
			return true
		}
		_, ok := h.gatePublicChatSessionForUser(w, r, uuidToString(m.UserID), uuidToString(m.WorkspaceID), uuidToString(id))
		return ok
	}
	if !chatAllowed() {
		return
	}
	visibleContext := func() (string, error) {
		input, err := h.scopedWorkInput(r.Context(), m, body.Kind, id)
		if err != nil || !projectID.Valid {
			return input, err
		}
		var project string
		err = h.DB.QueryRow(r.Context(), `SELECT title||E'\n'||coalesce(description,'') FROM project WHERE workspace_id=$1 AND id=$2`, m.WorkspaceID, projectID).Scan(&project)
		return input + "\n关联项目：" + project, err
	}
	input, err := visibleContext()
	if err != nil {
		roomError(w, err)
		return
	}
	runes := []rune(input)

	// Prior turns travel with this request only. Object access is checked above
	// and again before returning a response after the model call.
	var history []workbench.ContextTurn
	var board *workbench.Result
	historyCorpus, err := workbench.Load(r.Context(), h.DB, uuidToString(m.WorkspaceID), time.Now())
	if err != nil {
		roomError(w, err)
		return
	}
	for _, turn := range body.History {
		if len([]rune(turn.Question)) > 8000 || len([]rune(turn.Answer)) > 64000 {
			writeError(w, 422, "临时聊天记录过长")
			return
		}
		history = append(history, workbench.ContextTurn{Question: turn.Question, Answer: turn.Answer, Kind: "chat"})
		parsed := workbench.ResultFromAgentOutput(turn.Answer, turn.Question, historyCorpus, "", board)
		if parsed.Dynamic != nil && parsed.Dynamic.Plan != nil {
			board = &parsed
		}
	}
	if len(history) > 0 {
		runes = append(runes, []rune("\n本次临时聊天：\n"+workbench.ConversationContext(history, false)+workbench.BoardContext(board))...)
	}

	prompt := body.Prompt
	if prompt == "" {
		names := make([]string, 0, len(body.Files))
		for _, file := range body.Files {
			names = append(names, file.Filename)
		}
		prompt = strings.Join(names, "、")
	}
	instructions := "你是内置 Work，回答当前用户的临时 Sidechat 问题。不要把回复写回主群或主任务时间线。"
	if body.Permission == "full" {
		instructions += "用户选择了完全访问偏好；仍须在获准材料与 CLI 可见范围内操作。"
	}
	seed := sidechatSeed(body.Kind, uuidToString(id), string(runes)) + sideFileContext(body.Files)
	run := h.withWorkCLICreds(r.Context(), m, "sidechat:"+uuidToString(m.UserID)+":"+body.Kind+":"+uuidToString(id))
	if body.Kind == "room" {
		run = mobilework.WithRoom(run, uuidToString(id))
	}
	if body.Kind == "blueprint" {
		run = mobilework.WithProject(run, uuidToString(id))
	}
	if projectID.Valid {
		run = mobilework.WithProject(run, uuidToString(projectID))
	}
	answer, err := h.workText(run, uuidToString(m.WorkspaceID), instructions, seed, prompt)
	if err != nil {
		writeError(w, 503, fmt.Sprint(err))
		return
	}
	currentMember, memberErr := h.getWorkspaceMember(r.Context(), uuidToString(m.UserID), uuidToString(m.WorkspaceID))
	if memberErr != nil || currentMember.Role == "guest" {
		writeError(w, 403, "成员权限已失效")
		return
	}
	if !chatAllowed() {
		return
	}
	if _, err = visibleContext(); err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	corpus, err := workbench.Load(r.Context(), h.DB, uuidToString(m.WorkspaceID), time.Now())
	if err != nil {
		roomError(w, err)
		return
	}
	result := workbench.ResultFromAgentOutput(answer, prompt, corpus, h.workspaceWorkModel(r.Context(), uuidToString(m.WorkspaceID)), board)
	writeJSON(w, 200, map[string]any{"answer": answer, "result": result, "mock": mockWork()})
}
