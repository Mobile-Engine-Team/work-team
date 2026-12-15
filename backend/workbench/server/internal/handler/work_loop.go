package handler

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) runPersonalWorkLoop(ctx context.Context, m db.Member, conversation, projectID, prompt, seed string, corpus workbench.Corpus, model string, progress func(string), bases ...*workbench.Result) (workbench.Result, error) {
	progress("Work 正在执行")
	var base *workbench.Result
	if len(bases) > 0 {
		base = bases[0]
		seed += workbench.BoardContext(base)
	}
	if base != nil || strings.Contains(prompt, "看板") || strings.Contains(prompt, "可视化") {
		return h.generateView(ctx, uuidToString(m.WorkspaceID), corpus, conversation, model, uuidToString(m.UserID), prompt, seed, progress, ctx.Err, func(workbench.Result) error { return nil }, base)
	}
	raw, err := json.Marshal(corpus.Records)
	if err != nil {
		return workbench.Result{}, err
	}
	if len(raw) <= 120000 {
		seed += "\n当前可见团队业务资料（JSON）：\n" + string(raw)
	} else {
		seed += "\n资料超过本轮文本容量。请用户缩小到单个项目，勿宣称已检查完整团队资料。"
	}
	answer, err := h.workText(ctx, uuidToString(m.WorkspaceID), "", seed, prompt)
	if err != nil {
		return workbench.Result{}, err
	}
	return workbench.ResultFromAgentOutput(answer, prompt, corpus, model, bases...), nil
}
