package handler

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/projectplan"
	"github.com/multica-ai/multica/server/internal/service"
)

const launchTitle = "秋季新品全渠道发布筹备"
const launchDraft = "撰写秋季新品核心卖点与宣传文案"
const launchDescription = "结合《秋季同类新品卖点与定价对比报告 v1.2》，围绕全场景超长续航、轻量化随行机身与首发以旧换新三大核心卖点，输出官网主稿、社交媒体短文案及发布会邀约口径。"
const launchBackground = `【讨论背景摘要 · 来自新品发布组对齐】
1. 核心定位：主打「全场景 36 小时续航 + 轻量化随行设计 + 首发 VIP 专享换新补贴」三大差异点；
2. 交付要求：由内容文案智能体输出首波全渠道宣传主稿与海报标语，林知夏负责把关验收；
3. 下游衔接：文案验收通过并配合渠道排期表齐备后，直接解锁 VIP 客户发布公告。`

// The launch preset is opt-in and transactional. It seeds actual collaboration
// records without changing the signed-in user's identity or dispatching a model.
func (h *Handler) seedLaunchDemoWorkspace(ctx context.Context, tx pgx.Tx, ws, viewer pgtype.UUID) error {
	row := func(sql string, args ...any) (pgtype.UUID, error) {
		var id pgtype.UUID
		err := tx.QueryRow(ctx, sql, args...).Scan(&id)
		return id, err
	}
	exec := func(sql string, args ...any) error {
		_, err := tx.Exec(ctx, sql, args...)
		return err
	}
	if err := exec("UPDATE workspace SET issue_prefix='MKT',issue_counter=100 WHERE id=$1", ws); err != nil {
		return err
	}
	members := make(map[string]pgtype.UUID)
	for _, name := range []string{"陈浩", "林知夏", "苏晚"} {
		id, err := row(`INSERT INTO "user"(name,email) VALUES($1,gen_random_uuid()::text||'@demo.invalid') RETURNING id`, name)
		if err != nil {
			return err
		}
		if err := exec(`INSERT INTO member(workspace_id,user_id,role) VALUES($1,$2,'member')`, ws, id); err != nil {
			return err
		}
		members[name] = id
	}
	hao, lin, su := members["陈浩"], members["林知夏"], members["苏晚"]
	agents := make([]pgtype.UUID, 0, 4)
	for _, name := range []string{"竞品调研智能体", "内容文案智能体", "渠道排期智能体", "发布执行智能体"} {
		id, err := row(`INSERT INTO agent(workspace_id,owner_id,name,runtime_mode,description,instructions,permission_mode)
			VALUES($1,$2,$3,'local','新品发布协作演示','根据当前任务与已批准的素材完成分工。','public_to') RETURNING id`, ws, viewer, name)
		if err != nil {
			return err
		}
		if err := exec(`INSERT INTO agent_invocation_target(agent_id,target_type,target_id,created_by) VALUES($1,'workspace',$2,$3)`, id, ws, viewer); err != nil {
			return err
		}
		agents = append(agents, id)
	}
	research, copyAgent := agents[0], agents[1]
	squad, err := row(`INSERT INTO squad(workspace_id,name,description,leader_id,creator_id)
		VALUES($1,'新品发布协作小队','推进竞品调研、宣传文案与渠道发布。',$2,$3) RETURNING id`, ws, copyAgent, viewer)
	if err != nil {
		return err
	}
	for _, agent := range agents {
		if err := exec(`INSERT INTO squad_member(squad_id,member_type,member_id) VALUES($1,'agent',$2) ON CONFLICT DO NOTHING`, squad, agent); err != nil {
			return err
		}
	}
	project, err := row(`INSERT INTO project(workspace_id,title,description,status,lead_type,lead_id,priority,start_date,due_date)
		VALUES($1,$2,'完成秋季新品卖点提案、全渠道宣传物料和首批 VIP 发布。','in_progress','member',$3,'high','2026-12-10','2026-12-15') RETURNING id`, ws, launchTitle, lin)
	if err != nil {
		return err
	}
	type spec struct {
		title, body, kind, status, priority, due string
		assignee, owner                          pgtype.UUID
	}
	specs := []spec{
		{"竞品卖点与价格动态调研", "整理秋季同类新品卖点与定价对比报告。", "agent", "done", "high", "2026-12-12", research, lin},
		{launchDraft, launchDescription, "agent", "in_progress", "urgent", "2026-12-13", copyAgent, lin},
		{"审批并向首批 VIP 客户发送新品发布公告", "验收宣传文案并确认渠道排期后，发送首批 VIP 公告。", "member", "todo", "high", "2026-12-14", su, su},
		{"整理渠道宣传素材与排期表", "汇总官网、社交媒体、门店及发布会的宣传素材与上线排期。", "member", "todo", "medium", "2026-12-13", su, su},
	}
	created := "2026-12-10T16:30:00+08:00"
	graph := projectplan.Empty()
	issues := make([]pgtype.UUID, 0, len(specs))
	for i, s := range specs {
		result, err := h.IssueService.CreateInTransaction(ctx, tx, service.IssueCreateParams{
			WorkspaceID: ws, ProjectID: project, Title: s.title, Description: pgtype.Text{String: s.body, Valid: true},
			CreatorType: "member", CreatorID: hao, Status: "backlog", Priority: s.priority, AllowDuplicate: true,
		})
		if err != nil {
			return err
		}
		id := result.Issue.ID
		issues = append(issues, id)
		status := s.status
		if status == "done" {
			status = "in_progress" // Set to done after recording the approved report.
		}
		if err := exec(`UPDATE issue SET status=$2,assignee_type=$3,assignee_id=$4,owner_member_id=$5,
			due_date=$6::text::date,created_at=$7::text::timestamptz,updated_at=$7::text::timestamptz WHERE id=$1`, id, status, s.kind, s.assignee, s.owner, s.due, created); err != nil {
			return err
		}
		taskID := uuidToString(id)
		contract := projectplan.Contract{Title: s.title, Requirements: projectplan.Requirements(s.body), AssigneeType: s.kind, AssigneeID: uuidToString(s.assignee), DueDate: s.due}
		graph.Nodes = append(graph.Nodes, projectplan.Node{ID: taskID, IssueID: taskID, Contract: contract,
			Position: []projectplan.Position{{X: 60, Y: 100}, {X: 395, Y: 100}, {X: 735, Y: 190}, {X: 395, Y: 325}}[i],
			Baseline: &projectplan.Baseline{Contract: contract, Description: s.body, Status: s.status, ProjectID: uuidToString(project)}})
	}
	post := func(issue pgtype.UUID, kind string, who, parent pgtype.UUID, body, at string) (pgtype.UUID, error) {
		return row(`INSERT INTO comment(issue_id,workspace_id,author_type,author_id,parent_id,content,created_at,updated_at)
			VALUES($1,$2,$3,$4,$5,$6,$7::text::timestamptz,$7::text::timestamptz) RETURNING id`, issue, ws, kind, who, parent, body, at)
	}
	attach := func(issue, comment, agent pgtype.UUID, name, body, at string) error {
		file, err := row(`INSERT INTO attachment(workspace_id,issue_id,comment_id,uploader_type,uploader_id,filename,url,content_type,size_bytes,created_at)
			VALUES($1,$2,$3,'agent',$4,$5,'db-content:'||gen_random_uuid()::text,'text/markdown',$6,$7::text::timestamptz) RETURNING id`, ws, issue, comment, agent, name, len(body), at)
		if err != nil {
			return err
		}
		return exec(`INSERT INTO attachment_content VALUES($1,$2)`, file, []byte(body))
	}
	reportAt := "2026-12-12T09:20:00+08:00"
	report, err := post(issues[0], "agent", research, pgtype.UUID{}, "竞品价格与卖点对比 v1.2 已完成，请核对报告。", reportAt)
	if err != nil {
		return err
	}
	if err = attach(issues[0], report, research, "秋季同类新品卖点与定价对比报告_v1.2.md",
		"# 秋季同类新品卖点与定价对比报告 v1.2\n\n- 续航：聚焦 36 小时全场景使用。\n- 设计：强调轻量化随行。\n- 首发权益：VIP 以旧换新最高 600 元。\n", reportAt); err != nil {
		return err
	}
	if err = exec(`INSERT INTO issue_delivery_review(issue_id,version,executor_type,executor_id,attachments,decision,submitted_at,decided_at,decided_by,owner_member_id)
		VALUES($1,1,'agent',$2,issue_delivery_files($1),'approved',$4::text::timestamptz,$4::text::timestamptz,$3,$3)`, issues[0], research, lin, reportAt); err != nil {
		return err
	}
	if err = exec(`SELECT set_config('mobilework.review_issue',$1,true)`, uuidToString(issues[0])); err != nil {
		return err
	}
	if err = exec(`UPDATE issue SET status='done' WHERE id=$1`, issues[0]); err != nil {
		return err
	}
	for _, pair := range [][2]int{{0, 1}, {1, 2}, {3, 2}} {
		from, to := graph.Nodes[pair[0]].ID, graph.Nodes[pair[1]].ID
		graph.Edges = append(graph.Edges, projectplan.Edge{ID: from + ":" + to, From: from, To: to, Handoff: "完成并提交文件", RequiresDelivery: true})
	}
	raw, err := json.Marshal(graph)
	if err != nil {
		return err
	}
	if err = exec(`INSERT INTO project_blueprint_version(id,project_id,workspace_id,number,graph,request_id,reason,published_by)
		VALUES(gen_random_uuid(),$1,$2,1,$3,'launch-demo','调研、文案、渠道排期和 VIP 发布',$4)`, project, ws, raw, viewer); err != nil {
		return err
	}

	room, err := row(`INSERT INTO collaboration_room(workspace_id,project_id,owner_id,title,kind)
		VALUES($1,$2,$3,'渠道宣传素材与排期讨论','group') RETURNING id`, ws, project, viewer)
	if err != nil {
		return err
	}
	if err = exec(`INSERT INTO collaboration_participant SELECT $1,id FROM member WHERE workspace_id=$2`, room, ws); err != nil {
		return err
	}
	if err = exec(`INSERT INTO collaboration_room_agent(room_id,agent_id) SELECT $1,id FROM agent
		WHERE workspace_id=$2 AND (id=$3 OR id=$4 OR system_key='mobilework')`, room, ws, copyAgent, research); err != nil {
		return err
	}
	message, err := row(`INSERT INTO collaboration_message(room_id,sender_id,request_id,content,created_at)
		VALUES($1,$2,gen_random_uuid(),$3,$4::text::timestamptz) RETURNING id`, room, hao, launchBackground, created)
	if err != nil {
		return err
	}
	if err = exec(`INSERT INTO issue_message_source(issue_id,message_id,creator_id,request_id,normalized_title,background_summary)
		VALUES($1,$2,$3,gen_random_uuid(),$4,$5)`, issues[1], message, hao, launchDraft, launchBackground); err != nil {
		return err
	}
	if err = exec(`INSERT INTO issue_subscriber(issue_id,user_type,user_id,reason)
		VALUES($1,'member',$2,'manual') ON CONFLICT DO NOTHING`, issues[1], viewer); err != nil {
		return err
	}

	comments := []struct {
		kind                            string
		author                          pgtype.UUID
		clock, body, filename, filebody string
		reaction                        pgtype.UUID
	}{
		{"agent", copyAgent, "09:41", "已结合 #101 竞品对比报告完成首版宣传主稿 v1.0：围绕「36 小时全场景超长续航」「轻巧随行机身」「首发 VIP 专享换新礼遇」拟定主标语与 3 组渠道短文案，请 @林知夏 @苏晚 审阅。",
			"秋季新品核心卖点与宣传文案-v1.0.md", "# 秋季新品核心卖点与宣传文案 v1.0\n\n- 官网：36 小时全场景超长续航。\n- 社交：轻巧随行机身，旅途从容出发。\n- 邀约：首发 VIP 专享换新礼遇。\n", su},
		{"member", su, "09:54", "刚核对了线下门店展架和电商首图版心：主标语超过 16 个字在移动端会被截断！建议把第一条续航主标语精简到 14 字以内，另外在 VIP 礼遇里直接写明「最高 600 元以旧换新补贴」更有吸引力。", "", "", lin},
		{"member", lin, "10:06", "同意苏晚的渠道版面反馈，字数必须卡严！@内容文案智能体 请按「主标语 ≤14 字 + 明确写出最高 600 元换新补贴」立即更新一版 v1.1，其余两段结构保持不变。", "", "", pgtype.UUID{}},
		{"agent", copyAgent, "10:18", "已按 2 楼与 3 楼意见完成修订并上传 秋季新品核心卖点与宣传文案-v1.1.md：① 主标语已压缩为 12 字「36 小时续航，轻巧随行每一程」；② 第 3 节已补齐「首发 VIP 最高 600 元以旧换新补贴」条款，请 @林知夏 验收。",
			"秋季新品核心卖点与宣传文案-v1.1.md", "# 秋季新品核心卖点与宣传文案 v1.1\n\n## 官网主稿\n36 小时续航，轻巧随行每一程。\n\n## 社交媒体\n轻量化随行设计，适配每一次出发。\n\n## 发布会邀约\n首发 VIP 最高 600 元以旧换新补贴。\n", lin},
	}
	var parent pgtype.UUID
	for _, c := range comments {
		at := "2026-12-12T" + c.clock + ":00+08:00"
		id, err := post(issues[1], c.kind, c.author, parent, c.body, at)
		if err != nil {
			return err
		}
		parent = id
		if c.filename != "" {
			if err = attach(issues[1], id, copyAgent, c.filename, c.filebody, at); err != nil {
				return err
			}
		}
		if c.reaction.Valid {
			if err = exec(`INSERT INTO comment_reaction(comment_id,workspace_id,actor_type,actor_id,emoji) VALUES($1,$2,'member',$3,'👍')`, id, ws, c.reaction); err != nil {
				return err
			}
		}
	}
	// Use historical events from this preset, rather than automatic creation time.
	if err = exec(`DELETE FROM activity_log WHERE issue_id=$1`, issues[1]); err != nil {
		return err
	}
	if err = exec(`INSERT INTO activity_log(workspace_id,issue_id,actor_type,actor_id,action,details,created_at) VALUES
		($1,$2,'member',$3,'created',jsonb_build_object('project_title',$5::text,'owner_id',$6::uuid,'executor_id',$4::uuid),$7::text::timestamptz),
		($1,$2,'agent',$4,'delivery_updated',jsonb_build_object('filename','秋季新品核心卖点与宣传文案-v1.1.md'),'2026-12-12T10:18:01+08:00')`, ws, issues[1], hao, copyAgent, launchTitle, lin, created); err != nil {
		return err
	}
	return nil
}
