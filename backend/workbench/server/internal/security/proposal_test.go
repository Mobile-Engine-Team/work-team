package security

import "testing"

func TestProposalBoundary(t *testing.T) {
	for _, tc := range []struct {
		raw          string
		admin, valid bool
	}{
		{`{"operation":"task.split","data":{"tasks":[{"title":"甲"},{"title":"乙"}]}}`, false, true},
		{`{"operation":"task.split","data":{"tasks":[{"title":"甲"},{"title":"乙","status":"done"}]}}`, true, false},
		{`{"operation":"task.split","data":{"tasks":[{"title":"甲"}]}}`, true, false},
		{`{"operation":"task.create","data":{"title":"甲","assignee_type":"agent"}}`, true, false},
		{`{"operation":"project.create","data":{"title":"试点"}}`, false, true},
		{`{"operation":"task.update","target":"41bd8cee-e48e-4b30-8d17-051ec4355d07","data":{"status":"done"}}`, true, false},
		{`{"operation":"project.delete","data":{"title":"试点"}}`, true, false},
		{`{"operation":"agent.create","data":{"name":"审阅","instructions":"核对","visibility":"workspace"}}`, false, false},
		{`{"operation":"agent.create","data":{"name":"审阅","instructions":"核对","visibility":"private"}}`, false, true},
		{`{"operation":"agent.create","data":{"name":"审阅","instructions":"核对","custom_env":{"SECRET":"x"}}}`, true, false},
		{`{"operation":"member.invite","data":{"email":"a@example.test"}}`, false, false},
		{`{"operation":"task.comment","target":"bad","data":{"content":"x"}}`, true, false},
		{`{"operation":"task.comment","target":"41bd8cee-e48e-4b30-8d17-051ec4355d07","data":{"content":"x"}}`, false, true},
	} {
		_, p, err := ParseProposal("说明\n```work-action\n" + tc.raw + "\n```")
		if err != nil || (p.Validate(tc.admin) == nil) != tc.valid {
			t.Errorf("invalid result for %s", tc.raw)
		}
	}
	if _, p, err := ParseProposal("讨论一下创建项目，不要执行"); p != nil || err != nil {
		t.Fatal("prose must not create a proposal")
	}
	if _, _, err := ParseProposal("```work-action\n{}\n```\n```work-action\n{}\n```"); err == nil {
		t.Fatal("ambiguous output")
	}
}
