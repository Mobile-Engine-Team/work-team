package workbench

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func contextTurns(t *testing.T, text string) []ContextTurn {
	t.Helper()
	_, raw, _ := strings.Cut(text, "\n")
	var turns []ContextTurn
	if err := json.Unmarshal([]byte(raw), &turns); err != nil {
		t.Fatal(err)
	}
	return turns
}

func TestConversationContextPreservesGoalRecentCorrectionAndUTF8(t *testing.T) {
	turns := []ContextTurn{{Question: "原始目标：仅分析移动端", Answer: strings.Repeat("原始约束", 1500), Kind: "chat"}}
	for i := 1; i < 18; i++ {
		turns = append(turns, ContextTurn{Question: fmt.Sprintf("问题%d", i), Answer: strings.Repeat("中文上下文", 1500), Kind: "chat"})
	}
	turns[17].Question = "最新纠正：只列阻塞任务"
	turns[17].Answer += "结论：负责人尚未确认"
	text := ConversationContext(turns, false)
	got := contextTurns(t, text)
	if !utf8.ValidString(text) || len([]rune(text)) > 32200 {
		t.Fatal("context must remain valid bounded UTF-8")
	}
	if got[0].Question != turns[0].Question || got[len(got)-1].Question != turns[17].Question {
		t.Fatal("opening goal or recent correction dropped")
	}
	if !strings.HasSuffix(got[len(got)-1].Answer, "结论：负责人尚未确认") {
		t.Fatal("reply conclusion lost")
	}
	if len(got) >= len(turns) {
		t.Fatal("fixture must exercise budget selection")
	}
}
func TestConversationRoutingKeepsReferencesWithoutStaleBusinessClaims(t *testing.T) {
	turns := []ContextTurn{{Question: "查移动端项目", Title: "移动端进展", Kind: "workspace_view", Answer: "旧负责人张三", Attachments: "scope.txt：仅本周"}, {Question: "以后用中文", Kind: "chat", Answer: "好的，后续用中文"}}
	full := contextTurns(t, ConversationContext(turns, false))
	route := contextTurns(t, ConversationContext(turns, true))
	if full[0].Answer != "旧负责人张三" {
		t.Fatal("semantic context lost")
	}
	if strings.Contains(route[0].Answer, "张三") || route[0].Title != "移动端进展" || route[0].Attachments != turns[0].Attachments || route[1].Answer != turns[1].Answer {
		t.Fatal("routing lost references or included stale records")
	}
}
func TestContextAnswerExcludesLayoutAndRetainsSemanticReplies(t *testing.T) {
	d := NewDynamic()
	d.Plan = &Plan{Sections: []Region{{ID: "overview"}}}
	d.Claims["c1"] = Claim{Text: "上传任务受阻"}
	d.Sections["overview"] = Section{ContentRefs: []string{"c1"}, Surface: json.RawMessage(`{"components":[{"id":"secret-layout","component":"Prose","body":"先核对接口日志"}]}`)}
	answer := ContextAnswer(&Result{Dynamic: d, Evidence: []Evidence{{Title: "弱网上传"}}})
	if !strings.Contains(answer, "上传任务受阻") || !strings.Contains(answer, "先核对接口日志") || !strings.Contains(answer, "弱网上传") || strings.Contains(answer, "secret-layout") {
		t.Fatal(answer)
	}
	if ContextAnswer(&Result{Markdown: "普通回答"}) != "普通回答" {
		t.Fatal("markdown lost")
	}
}

func TestConversationContextRetainsCompleteSmallHistory(t *testing.T) {
	turns := []ContextTurn{{Question: strings.Repeat("中", 5000), Answer: "完整结尾", Kind: "chat"}}
	got := contextTurns(t, ConversationContext(turns, false))
	if got[0].Question != turns[0].Question {
		t.Fatal("history below budget was truncated")
	}
}
func TestConversationContextCompressesMiddleTurnsExplicitly(t *testing.T) {
	turns := []ContextTurn{{Question: "opening", Kind: "chat"}}
	for i := 0; i < 60; i++ {
		turns = append(turns, ContextTurn{Question: fmt.Sprintf("middle-constraint-%d", i), Answer: strings.Repeat("中", 2000), Kind: "chat"})
	}
	result := ConversationContext(turns, false)
	if !strings.Contains(result, "context_summary") || !strings.Contains(result, "middle-constraint-0") || len([]rune(result)) > 32200 {
		t.Fatal("missing bounded middle context")
	}
}

func TestContextAnswerPreservesTextBeforeBudgeting(t *testing.T) {
	reply := strings.Repeat("中", 6000) + "完整结论"
	if ContextAnswer(&Result{Markdown: reply}) != reply {
		t.Fatal("reply was shortened before the conversation budget was applied")
	}
}
