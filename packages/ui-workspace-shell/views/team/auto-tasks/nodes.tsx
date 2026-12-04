import type { RelayNode } from "./api";
import {
  CONTEXT_VARS,
  TRIGGER_CATEGORIES,
  TRIGGER_OPTIONS,
  WAIT_EVENT_OPTIONS,
  isScheduleEvent,
} from "./api";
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
  const event = String(cfg.event || "room.message_created");
  const schedule = isScheduleEvent(event);
  const set = (key: string, value: string | number) =>
    onChange({ ...node, config: { ...cfg, [key]: value } });
  return (
    <div className="auto-task-node" data-kind="trigger">
      <header>触发源</header>
      <Field label="事件">
        <select
          aria-label="触发事件"
          value={event}
          onChange={(e) => {
            const next = e.target.value;
            const base: Record<string, unknown> = {
              event: next,
              room_id: cfg.room_id || "",
              issue_id: cfg.issue_id || "",
            };
            if (isScheduleEvent(next)) {
              base.timezone = cfg.timezone || "Asia/Shanghai";
              if (next === "schedule.at") base.at = cfg.at || "";
              if (next === "schedule.every") base.every_seconds = cfg.every_seconds || 300;
              if (next === "schedule.cron") base.cron = cfg.cron || "0 9 * * 1-5";
            } else if (next === "room.message_created" || next === "comment.created") {
              base.keyword = cfg.keyword || "";
            }
            onChange({ ...node, config: base });
          }}
        >
          {TRIGGER_CATEGORIES.map((cat) => (
            <optgroup key={cat} label={cat}>
              {TRIGGER_OPTIONS.filter((o) => o.category === cat).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <p className="auto-task-field-hint">
        {TRIGGER_OPTIONS.find((o) => o.value === event)?.hint || ""}
        {event === "issue.status_changed"
          ? " 可与「评论」等触发并存：每个触发只走进自己连出的节点；驳回改回进行中会再次走进修复。"
          : ""}
      </p>
      {schedule ? (
        <>
          <Field label="时区">
            <Input value={String(cfg.timezone || "UTC")} onChange={(e) => set("timezone", e.target.value)} placeholder="Asia/Shanghai" />
          </Field>
          {event === "schedule.at" && (
            <Field label="触发时刻（RFC3339）">
              <Input value={String(cfg.at || "")} onChange={(e) => set("at", e.target.value)} placeholder="2026-12-05T09:00:00+08:00" />
            </Field>
          )}
          {event === "schedule.every" && (
            <Field label="周期（秒，≥60）">
              <Input
                type="number"
                min={60}
                value={String(cfg.every_seconds || 300)}
                onChange={(e) => set("every_seconds", Number(e.target.value) || 60)}
              />
            </Field>
          )}
          {event === "schedule.cron" && (
            <Field label="Cron（五段）">
              <Input value={String(cfg.cron || "")} onChange={(e) => set("cron", e.target.value)} placeholder="0 9 * * 1-5" />
            </Field>
          )}
        </>
      ) : (
        (event === "room.message_created" || event === "comment.created") && (
          <Field label="关键词（可选）">
            <Input
              value={String(cfg.keyword || "")}
              onChange={(e) => set("keyword", e.target.value)}
              placeholder="例如：询价"
            />
          </Field>
        )
      )}
      <Field label="绑定群 ID（可选）">
        <Input value={String(cfg.room_id || "")} onChange={(e) => set("room_id", e.target.value)} placeholder="留空=工作区内匹配" />
      </Field>
      <Field label="绑定任务 ID（可选）">
        <Input value={String(cfg.issue_id || "")} onChange={(e) => set("issue_id", e.target.value)} placeholder="留空=不限任务" />
      </Field>
      {event === "issue.status_changed" && (
        <Field label="目标状态">
          <Input value={String(cfg.status || "")} onChange={(e) => set("status", e.target.value)} placeholder="如 in_progress / in_review / done" />
        </Field>
      )}
      {(event === "comment.created" || event === "room.message_created") && (
        <Field label="谁触发">
          <select
            aria-label="谁触发"
            value={String(cfg.actor_type || "")}
            onChange={(e) => set("actor_type", e.target.value)}
          >
            <option value="">不限</option>
            <option value="member">仅成员（人）</option>
            <option value="agent">仅智能体</option>
          </select>
        </Field>
      )}
    </div>
  );
}

export function WaitNodeEditor({
  node,
  onChange,
}: {
  node: RelayNode;
  onChange: (next: RelayNode) => void;
}) {
  const cfg = node.config;
  const event = String(cfg.event || "issue.status_changed");
  const set = (key: string, value: string) =>
    onChange({ ...node, config: { ...cfg, [key]: value } });
  return (
    <div className="auto-task-node" data-kind="wait">
      <header>等待（旧节点）</header>
      <p className="auto-task-field-hint">
        新流程请用连线 +「请求执行 → 下一步何时开始」。此节点仅兼容旧画布。
      </p>
      <Field label="等待事件">
        <select aria-label="等待事件" value={event} onChange={(e) => set("event", e.target.value)}>
          {WAIT_EVENT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      {event === "issue.status_changed" && (
        <Field label="目标状态">
          <Input
            value={String(cfg.status || "")}
            onChange={(e) => set("status", e.target.value)}
            placeholder="如 in_review / done"
          />
        </Field>
      )}
      <Field label="标题需包含（可选）">
        <Input
          value={String(cfg.title_prefix || "")}
          onChange={(e) => set("title_prefix", e.target.value)}
          placeholder="如 [FIX]"
        />
      </Field>
      <label className="auto-task-check">
        <input
          type="checkbox"
          checked={String(cfg.link_parent || "") === "true"}
          onChange={(e) => set("link_parent", e.target.checked ? "true" : "false")}
        />
        关联父任务（子任务标题/描述须含暂停时的任务 ID）
      </label>
      <label className="auto-task-check">
        <input
          type="checkbox"
          checked={String(cfg.same_issue || "") === "true"}
          onChange={(e) => set("same_issue", e.target.checked ? "true" : "false")}
        />
        仅同一任务（状态变更发生在触发时的那个任务上）
      </label>
      {(event === "room.message_created" || event === "comment.created") && (
        <Field label="关键词（可选）">
          <Input
            value={String(cfg.keyword || "")}
            onChange={(e) => set("keyword", e.target.value)}
            placeholder="正文需包含"
          />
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
  const insertVar = (key: string) => {
    const cur = String(cfg.prompt || "");
    set("prompt", `${cur}{{${key}}}`);
  };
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
                      subject_type: "agent",
                      agent_id: String(cfg.agent_id || agents[0]?.id || ""),
                      prompt: String(cfg.prompt || ""),
                      include_history: String(cfg.include_history || "true"),
                      continue_when: String(cfg.continue_when || "task_done"),
                      wait_event: String(cfg.wait_event || ""),
                      status: String(cfg.status || ""),
                      title_prefix: String(cfg.title_prefix || ""),
                      link_parent: String(cfg.link_parent || ""),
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
              placeholder="可用 {{room_id}} {{issue_id}} 等变量"
              rows={3}
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="执行智能体">
            <select
              aria-label="执行智能体"
              value={String(cfg.agent_id || "")}
              onChange={(e) =>
                onChange({
                  ...node,
                  config: { ...cfg, subject_type: "agent", agent_id: e.target.value },
                })
              }
            >
              <option value="">选择智能体</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="提示词（必填）">
            <Textarea
              value={String(cfg.prompt || "")}
              onChange={(e) => set("prompt", e.target.value)}
              placeholder="执行时注入的说明，可用 {{room_id}} {{recent_messages}} 等"
              rows={6}
            />
          </Field>
          <div className="auto-task-context-vars" aria-label="插入上下文变量">
            <span>插入变量</span>
            {CONTEXT_VARS.map((v) => (
              <button key={v.key} type="button" onClick={() => insertVar(v.key)} title={v.label}>
                {`{{${v.key}}}`}
              </button>
            ))}
          </div>
          <label className="auto-task-check">
            <input
              type="checkbox"
              checked={String(cfg.include_history || "true") !== "false"}
              onChange={(e) => set("include_history", e.target.checked ? "true" : "false")}
            />
            附带群近期消息（多步请求执行会共享同一触发上下文）
          </label>
          <Field label="下一步何时开始">
            <select
              aria-label="下一步何时开始"
              value={
                String(cfg.continue_when || "") === "event" || String(cfg.wait_event || "")
                  ? "event"
                  : String(cfg.continue_when || "task_done")
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v === "event") {
                  onChange({
                    ...node,
                    config: {
                      ...cfg,
                      continue_when: "event",
                      wait_event: String(cfg.wait_event || "issue.status_changed"),
                      status: String(cfg.status || "in_review"),
                      title_prefix: String(cfg.title_prefix || ""),
                      link_parent: String(cfg.link_parent || "false"),
                    },
                  });
                  return;
                }
                onChange({
                  ...node,
                  config: {
                    ...cfg,
                    continue_when: v,
                    wait_event: "",
                    status: "",
                    title_prefix: "",
                    link_parent: "",
                  },
                });
              }}
            >
              <option value="task_done">本步智能体执行完成后再走连线</option>
              <option value="event">等到业务事件后再走连线</option>
              <option value="immediate">不等待，立刻走连线</option>
            </select>
          </Field>
          {(String(cfg.continue_when || "") === "event" || String(cfg.wait_event || "")) && (
            <>
              <Field label="等待事件">
                <select
                  aria-label="等待事件"
                  value={String(cfg.wait_event || "issue.status_changed")}
                  onChange={(e) => set("wait_event", e.target.value)}
                >
                  {WAIT_EVENT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              {String(cfg.wait_event || "issue.status_changed") === "issue.status_changed" && (
                <Field label="目标状态">
                  <Input
                    value={String(cfg.status || "")}
                    onChange={(e) => set("status", e.target.value)}
                    placeholder="如 in_review / done"
                  />
                </Field>
              )}
              <Field label="标题需包含（可选）">
                <Input
                  value={String(cfg.title_prefix || "")}
                  onChange={(e) => set("title_prefix", e.target.value)}
                  placeholder="如 [FIX]"
                />
              </Field>
              <label className="auto-task-check">
                <input
                  type="checkbox"
                  checked={String(cfg.link_parent || "") === "true"}
                  onChange={(e) => set("link_parent", e.target.checked ? "true" : "false")}
                />
                关联父任务（子任务标题/描述须含本步开始时的任务 ID）
              </label>
            </>
          )}
          <p className="auto-task-field-hint">
            工作流靠连线排队：A→B 表示 A 按上面规则完成后再跑 B；从 A 拉两条线到 B、C 表示并行。指令不会用你的账号发到群里。
          </p>
        </>
      )}
    </div>
  );
}
