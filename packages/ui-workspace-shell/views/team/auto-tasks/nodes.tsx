import type { RelayNode } from "./api";
import { TRIGGER_OPTIONS } from "./api";
import { Field, Input, Textarea } from "../ui";

type AgentOption = { id: string; name: string };
type MemberOption = { user_id: string; name: string };

export function TriggerNodeEditor({
  node,
  onChange,
}: {
  node: RelayNode;
  onChange: (next: RelayNode) => void;
}) {
  const cfg = node.config;
  const set = (key: string, value: string) =>
    onChange({ ...node, config: { ...cfg, [key]: value } });
  return (
    <div className="auto-task-node" data-kind="trigger">
      <header>触发源</header>
      <Field label="事件">
        <select
          aria-label="触发事件"
          value={String(cfg.event || "room.message_created")}
          onChange={(e) => set("event", e.target.value)}
        >
          {TRIGGER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="关键词（可选）">
        <Input
          value={String(cfg.keyword || "")}
          onChange={(e) => set("keyword", e.target.value)}
          placeholder="例如：询价"
        />
      </Field>
      <Field label="绑定群 ID（可选）">
        <Input value={String(cfg.room_id || "")} onChange={(e) => set("room_id", e.target.value)} placeholder="留空=工作区内匹配" />
      </Field>
      <Field label="绑定任务 ID（可选）">
        <Input value={String(cfg.issue_id || "")} onChange={(e) => set("issue_id", e.target.value)} placeholder="留空=不限任务" />
      </Field>
      {String(cfg.event) === "issue.status_changed" && (
        <Field label="目标状态">
          <Input value={String(cfg.status || "")} onChange={(e) => set("status", e.target.value)} placeholder="如 done" />
        </Field>
      )}
    </div>
  );
}

export function ActionNodeEditor({
  node,
  agents,
  members,
  onChange,
}: {
  node: RelayNode;
  agents: AgentOption[];
  members: MemberOption[];
  onChange: (next: RelayNode) => void;
}) {
  const cfg = node.config;
  const set = (key: string, value: string) =>
    onChange({ ...node, config: { ...cfg, [key]: value } });
  const kind = node.type === "notify" ? "notify" : "run";
  return (
    <div className="auto-task-node" data-kind={kind}>
      <header>动作</header>
      <Field label="类型">
        <select
          aria-label="动作类型"
          value={kind}
          onChange={(e) => {
            const nextType = e.target.value === "notify" ? "notify" : "run";
            onChange({
              ...node,
              type: nextType,
              config:
                nextType === "notify"
                  ? { member_id: String(cfg.member_id || ""), message: String(cfg.message || "") }
                  : {
                      subject_type: String(cfg.subject_type || "squad_leader"),
                      agent_id: String(cfg.agent_id || ""),
                      prompt: String(cfg.prompt || ""),
                    },
            });
          }}
        >
          <option value="run">请求执行</option>
          <option value="notify">通知成员</option>
        </select>
      </Field>
      {kind === "notify" ? (
        <>
          <Field label="通知谁">
            <select
              aria-label="通知成员"
              value={String(cfg.member_id || "")}
              onChange={(e) => set("member_id", e.target.value)}
            >
              <option value="">选择成员</option>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="文案">
            <Textarea
              value={String(cfg.message || "")}
              onChange={(e) => set("message", e.target.value)}
              placeholder="通知正文"
              rows={3}
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="执行方">
            <select
              aria-label="执行方"
              value={
                String(cfg.subject_type) === "squad_leader"
                  ? "squad_leader"
                  : `agent:${String(cfg.agent_id || "")}`
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v === "squad_leader") {
                  onChange({
                    ...node,
                    config: { ...cfg, subject_type: "squad_leader", agent_id: "" },
                  });
                } else {
                  onChange({
                    ...node,
                    config: {
                      ...cfg,
                      subject_type: "agent",
                      agent_id: v.replace(/^agent:/, ""),
                    },
                  });
                }
              }}
            >
              <option value="squad_leader">小队队长</option>
              {agents.map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="提示词（必填）">
            <Textarea
              value={String(cfg.prompt || "")}
              onChange={(e) => set("prompt", e.target.value)}
              placeholder="执行时注入的说明"
              rows={5}
            />
          </Field>
        </>
      )}
    </div>
  );
}
