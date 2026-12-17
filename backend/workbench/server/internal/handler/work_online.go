package handler

import (
	"context"
	"errors"
	"os"

	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workMemberKey struct{}

func onlineWork() bool { return os.Getenv("WORKBENCH_ONLINE") == "1" }

func (h *Handler) generateView(ctx context.Context, ws string, c workbench.Corpus, id, model, user, prompt, history string, progress func(string), check func() error, publish func(workbench.Result) error, base *workbench.Result) (workbench.Result, error) {
	if hostedModel, err := mobilework.HostedModel(); err == nil && hostedModel != "" {
		runner := workbench.MCBoardRunner{Answer: func(ctx context.Context, system, input, prompt, _ string) (string, error) {
			return mobilework.BoardAnswer(mobilework.WithHostedRun(ctx), system, input, prompt, "")
		}}
		return workbench.GenerateDynamic(ctx, runner, c, id, hostedModel, user, prompt, history, progress, check, publish, base)
	}
	client, err := h.resolveWorkspaceDefaultModelClient(ctx, parseUUID(ws))
	if err != nil || client == nil {
		return workbench.Result{}, errors.New("团队助手尚未配置可用模型，请在能力库添加团队模型或配置云端模型")
	}
	runner := workbench.MCBoardRunner{Answer: func(ctx context.Context, system, input, prompt, _ string) (string, error) {
		return client.GenerateText(ctx, system, input, prompt)
	}}
	return workbench.GenerateDynamic(ctx, runner, c, id, "workspace-catalog", user, prompt, history, progress, check, publish, base)
}

func (h *Handler) viewFallback(_ context.Context, _ db.Member, corpus workbench.Corpus, prompt string, base *workbench.Result) (workbench.Result, error) {
	if mockWork() {
		return mockWorkbench(corpus, prompt, base)
	}
	return workbench.Result{}, errors.New("云端 Work 未生成可用视图")
}
