package workbench_test

import (
	"context"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	"os"
	"testing"
	"time"
)

// Uses synthetic issue data only; never send a live workspace to a test model.
func TestLiveMCBoard(t *testing.T) {
	model := os.Getenv("WORKBENCH_TEST_LIVE_MODEL")
	if model == "" {
		t.Skip("requires explicit live MC model")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	c := workbench.Corpus{At: time.Now().UTC().Format(time.RFC3339), Records: []workbench.Evidence{{ID: "issue:11111111-1111-4111-8111-111111111111", Kind: "issue", ObjectID: "11111111-1111-4111-8111-111111111111", Title: "验收样例任务", Status: "todo", Version: "1"}}}
	updates := 0
	res, err := workbench.GenerateDynamic(ctx, workbench.MCBoardRunner{Answer: mobilework.Answer}, c, "live-mc-test", model, "test", "请用任务记录列表生成一个 A2UI 看板，按实际任务数据绑定。", "", func(string) {}, ctx.Err, func(workbench.Result) error { updates++; return nil })
	if err != nil {
		t.Fatalf("generate: %v; validation=%v", err, res.ValidationErrors)
	}
	if res.Runtime != "mc-a2ui" || res.Model != model || !res.Dynamic.Complete || len(res.Evidence) != 1 || len(res.Dynamic.Datasets) == 0 || len(res.Dynamic.Sections) == 0 || updates < 3 {
		t.Fatal("incomplete, ungrounded or wrong model")
	}
}
