package security

import (
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"strings"
)

// Capability metadata, not intent matching. Only declared business fields can
// reach a human review. The model never controls the URL, method or identity.
type Capability struct {
	Label, Entity, Fields, Required string
	Admin                           bool
}

var Capabilities = map[string]Capability{
	"task.split":     {"拆解任务并逐项确认", "", "tasks", "tasks", false},
	"task.create":    {"新建任务", "", "title description project_id priority due_date owner_member_id assignee_id assignee_type", "title", false},
	"task.update":    {"修改任务", "issue", "title description block_reason priority due_date assignee_type assignee_id", "", false},
	"task.approve":   {"通过任务验收", "issue", "note", "", false},
	"task.reject":    {"打回任务", "issue", "note", "note", false},
	"task.remind":    {"发送任务提醒", "issue", "recipient_id content", "recipient_id content", false},
	"room.remind":    {"发送群内定向提醒", "collaboration_room", "recipient_id content", "recipient_id content", false},
	"task.comment":   {"追加任务评论", "issue", "content", "content", false},
	"project.create": {"新建项目", "", "title description", "title", false},
	"project.update": {"修改项目", "project", "title description", "", false},
	"blueprint.save": {"保存蓝图草稿", "project", "expected_revision graph", "expected_revision graph", false},
	"agent.create":   {"创建智能体", "", "name description instructions visibility", "name instructions", false},
	"agent.update":   {"调整智能体", "agent", "name description instructions", "", false},
	"squad.create":   {"创建智能体小队", "", "name description instructions leader_id", "name leader_id", true},
	"squad.update":   {"调整智能体小队", "squad", "name description instructions leader_id", "", true},
	"member.invite":  {"邀请团队成员", "", "email", "email", true},
	"room.invite":    {"邀请加入现有群聊", "collaboration_room", "members agent_ids squad_ids summary", "summary", false},
	"room.create":    {"创建协作群", "", "title members agent_ids squad_ids", "title", false},
}

type Proposal struct {
	Operation string         `json:"operation"`
	Target    string         `json:"target"`
	Data      map[string]any `json:"data"`
}

func (p Proposal) Validate(admin bool) error {
	cap, ok := Capabilities[p.Operation]
	if !ok || cap.Admin && !admin {
		return errors.New("此操作不在当前成员可代办的范围内")
	}
	if cap.Entity != "" || (p.Operation == "task.split" && p.Target != "") {
		id, err := uuid.Parse(p.Target)
		if err != nil || id.String() != p.Target {
			return errors.New("请明确指定操作对象")
		}
	} else if p.Target != "" {
		return errors.New("创建操作不需要目标编号")
	}
	if p.Data == nil || (len(p.Data) == 0 && p.Operation != "task.approve") {
		return errors.New("未提供修改内容")
	}
	for key, value := range p.Data {
		if key == "" || strings.ContainsAny(key, " \t\n") || !strings.Contains(" "+cap.Fields+" ", " "+key+" ") {
			return errors.New("操作包含未授权字段")
		}
		switch key {
		case "tasks":
			tasks, ok := value.([]any)
			if !ok || len(tasks) < 2 || len(tasks) > 12 {
				return errors.New("每次请拆解为 2 至 12 个任务")
			}
			for _, task := range tasks {
				data, _ := task.(map[string]any)
				if err := (Proposal{Operation: "task.create", Data: data}).Validate(admin); err != nil {
					return err
				}
			}
		case "graph":
			if _, ok := value.(map[string]any); !ok {
				return errors.New("蓝图格式无效")
			}
		case "expected_revision":
			if _, ok := value.(float64); !ok {
				return errors.New("蓝图版本无效")
			}
		case "members", "agent_ids", "squad_ids":
			array, ok := value.([]any)
			if !ok {
				return errors.New("成员列表无效")
			}
			for _, item := range array {
				v, _ := item.(string)
				if _, err := uuid.Parse(v); err != nil {
					return errors.New("成员编号无效")
				}
			}
		default:
			if v, ok := value.(string); !ok || strings.TrimSpace(v) == "" {
				return errors.New("字段格式无效：" + key)
			}
		}
		if strings.HasSuffix(key, "_id") {
			s, _ := value.(string)
			if _, err := uuid.Parse(s); err != nil {
				return errors.New("对象编号无效，请重新选择")
			}
		}
	}
	for _, key := range strings.Fields(cap.Required) {
		v := p.Data[key]
		if v == nil || v == "" {
			return errors.New("缺少必要字段：" + key)
		}
	}
	if (p.Data["assignee_type"] == nil) != (p.Data["assignee_id"] == nil) {
		return errors.New("执行者类型和编号须同时提供")
	}
	if strings.HasSuffix(p.Operation, ".remind") && len([]rune(p.Data["content"].(string))) > 500 {
		return errors.New("提醒内容不能超过 500 字")
	}
	if p.Operation == "agent.create" && p.Data["visibility"] != nil && p.Data["visibility"] != "private" {
		if p.Data["visibility"] != "workspace" {
			return errors.New("智能体可见范围须为 private 或 workspace")
		}
		if !admin {
			return errors.New("只有管理员可以创建共享智能体")
		}
	}
	return nil
}
func ParseProposal(text string) (string, *Proposal, error) {
	const marker = "```work-action"
	pos := strings.Index(text, marker)
	if pos < 0 {
		return text, nil, nil
	}
	raw, tail, closed := strings.Cut(text[pos+len(marker):], "```")
	var p Proposal
	if !closed || strings.TrimSpace(tail) != "" || len(raw) > 65536 || json.Unmarshal([]byte(raw), &p) != nil {
		return strings.TrimSpace(text[:pos]), nil, errors.New("操作草稿格式无效，请重新生成")
	}
	return strings.TrimSpace(text[:pos]), &p, nil
}
