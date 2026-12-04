package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	"github.com/multica-ai/multica/server/internal/workdispatch"
	"os"
	"time"
)

func (d *Daemon) runManagedWork(ctx context.Context, t Task, provider string) (TaskResult, error) {
	r := t.WorkRequest
	if r.Workspace != t.WorkspaceID || provider != "mc" || t.AuthToken == "" {
		return TaskResult{}, errors.New("invalid managed Work claim")
	}
	ctx = mobilework.WithCreds(ctx, mobilework.Creds{
		ServerURL: d.cfg.ServerBaseURL, Token: t.AuthToken, WorkspaceID: t.WorkspaceID,
		UserID: r.Owner, SessionKey: r.Session, Room: r.Room, Project: r.Project,
	})
	if dir := mobilework.LookupProjectWorkDir(r.Owner, r.Project); dir != "" {
		ctx = mobilework.WithWorkDir(ctx, dir)
	}
	var answer string
	var err error
	switch r.Kind {
	case "view", "fallback":
		var v workdispatch.View
		if err = json.Unmarshal([]byte(r.Input), &v); err != nil {
			return TaskResult{}, err
		}
		// Online retries must use the real selected model. Never turn a
		// failed generation into a successful explicit-mock board.
		pi := workbench.NewPi(workbench.PiConfig{Key: os.Getenv("MULTICA_LLM_API_KEY"), BaseURL: os.Getenv("MULTICA_LLM_BASE_URL"), DefaultModel: os.Getenv("MULTICA_LLM_DEFAULT_MODEL"), Script: os.Getenv("MULTICA_WORKBENCH_PI_SCRIPT")})
		child, stop := context.WithTimeout(ctx, mobilework.TurnTimeout())
		defer stop()
		var runner workbench.DynamicRunner = pi
		model, e := mobilework.ResolveModel(r.Model)
		if pi.Enabled() {
			model, e = pi.Select("")
			if e != nil {
				return TaskResult{}, e
			}
			go pi.Warmup(child)
			for pi.Status() != "ready" {
				select {
				case <-child.Done():
					return TaskResult{}, child.Err()
				case <-time.After(100 * time.Millisecond):
				}
			}
		} else {
			if e != nil {
				return TaskResult{}, e
			}
			runner = workbench.MCBoardRunner{Answer: mobilework.BoardAnswer}
		}
		seq := 0
		result, e := workbench.GenerateDynamic(child, runner, v.Corpus, v.ID, model, v.User, r.Prompt, v.History, func(string) {}, child.Err, func(p workbench.Result) error {
			raw, e := json.Marshal(p)
			if e != nil {
				return e
			}
			cipher, e := r.Seal(t.ID, string(raw))
			if e != nil {
				return e
			}
			seq++
			return d.client.ReportProgress(child, t.ID, "work-partial:"+cipher, seq, 0)
		}, v.Base)
		err = e
		if err == nil {
			raw, e := json.Marshal(result)
			answer, err = string(raw), e
		}
	case "conversation":
		turn, e := mobilework.Conversation(ctx, r.Input, r.Prompt, r.Model)
		err = e
		if err == nil {
			v, e := json.Marshal(turn)
			answer, err = string(v), e
		}
	case "text":
		answer, err = mobilework.Run(ctx, r.Instructions, r.Input, r.Prompt, r.Model)
	case "answer":
		answer, err = mobilework.Answer(ctx, r.Instructions, r.Input, r.Prompt, r.Model)
	default:
		return TaskResult{}, errors.New("unsupported managed Work operation")
	}
	if err != nil {
		return TaskResult{}, fmt.Errorf("local Work execution failed: %w", err)
	}
	sealed, err := r.Seal(t.ID, answer)
	return TaskResult{Status: "completed", Comment: sealed}, err
}
