package handler

import (
	"strings"
	"testing"
)

func TestRoomTaskProposalFormat(t *testing.T) {
	valid := `{"title":"核对回执","description":"对照已保存记录验证回执。"}`
	for _, input := range []string{valid, " \n" + valid + "\n ", "```json\n" + valid + "\n```"} {
		got, err := parseRoomTaskProposal(input)
		if err != nil || got != "room-task-proposal:"+valid {
			t.Fatalf("valid proposal rejected: %q %v", got, err)
		}
	}
	for _, input := range []string{"", `{"title":"核对"}`, `{"title":" ","description":"有效描述"}`, `{"title":"核对","description":" "}`, "已创建任务", `{"title":"核对","description":"有效描述"} trailing`, `{"title":"` + strings.Repeat("字", 201) + `","description":"有效描述"}`} {
		if _, err := parseRoomTaskProposal(input); err == nil {
			t.Fatal("invalid proposal accepted")
		}
	}
}
