package handler

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// personalWorkInstructions: one agent loop for chat, boards, coding, and CLI.
const personalWorkInstructions = `你是内置 Work。用完整工具、技能与 workteam CLI 完成当前问题；聊天消息只读；不要声称已执行未执行的操作。
需要产品指引时使用 guidance 技能。
需要进度/看板/可视化数据视图时使用 a2ui 与 a2ui-standard 技能：先用 workteam CLI 拉取真实数据，再按 A2UI 1.0 输出 createSurface → updateComponents → updateDataModel（必须用 <a2ui-json>…</a2ui-json> 包裹真实 JSON ops）。看板主体必须是 DataTable/Chart 等可视组件，禁止只用文字描述「已按 A2UI 输出看板」。禁止私有 plan/section/final 与 answer/v1 组件名。用户明确允许静态演示数据时可用虚构示例并注明。简短 Markdown 说明可放在 JSON 块外。
普通回答使用 Markdown。`

// runPersonalWorkLoop runs one Mobile Coder agent turn and maps the reply to a
// workbench Result (Markdown and/or A2UI). No chat/view/work router.
func (h *Handler) runPersonalWorkLoop(ctx context.Context, m db.Member, conversation, projectID, prompt, seed string, corpus workbench.Corpus, model string, progress func(string), bases ...*workbench.Result) (workbench.Result, error) {
	progress("Work 正在执行")
	if len(bases) > 0 {
		seed += workbench.BoardContext(bases[0])
	}
	if h.teamWorkWorkspace(ctx, m.WorkspaceID) {
		var base *workbench.Result
		if len(bases) > 0 {
			base = bases[0]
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
	session := h.withWorkCLICreds(ctx, m, conversation)
	if projectID != "" {
		session = mobilework.WithProject(session, projectID)
	}
	answer, err := h.workText(session, uuidToString(m.WorkspaceID), "", "session_id="+conversation+"\n"+thickPersonalSeed("", seed), prompt)
	if err != nil {
		return workbench.Result{}, err
	}
	return workbench.ResultFromAgentOutput(answer, prompt, corpus, model, bases...), nil
}
