package handler

import "testing"

func TestNamesRoomWork(t *testing.T) {
	for body, want := range map[string]bool{"@Work 请总结": true, "请 @work，跟进": true, "@团队助手：总结": true, "person@work.com": false, "@Workshop": false, "普通消息": false} {
		if namesRoomWork(body) != want {
			t.Errorf("unexpected Work routing: %q", body)
		}
	}
}

func TestRoomTaskPromptAliases(t *testing.T) {
	for _, prompt := range []string{conversationTaskPrompt, "@团队助手 请分析当前会话记录，提炼可执行事项，创建任务并关联到本会话。\n跟进验收"} {
		if !isConversationTaskPrompt(prompt) {
			t.Errorf("missing task proposal: %q", prompt)
		}
	}
	if isConversationTaskPrompt("@团队助手 请帮我总结") {
		t.Fatal("normal question treated as proposal")
	}
}
