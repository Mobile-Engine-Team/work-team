import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Clock3, Pencil, Radar } from "lucide-react";
import { request } from "../workbench/api";
import { useTeam, useTeamAction } from "./client";
import { Action, Failure, Field, Input, Modal, Textarea } from "./ui";

const PatrolSchema = z.object({
  agent_id: z.string(),
  enabled: z.boolean(),
  rules_prompt: z.string(),
  focus_prompt: z.string(),
  schedule_kind: z.enum(["interval", "cron"]).catch("interval"),
  interval_seconds: z.number().int().catch(3600),
  cron_expr: z.string().catch(""),
  timezone: z.string().catch("Asia/Shanghai"),
  next_run_at: z.string().nullable().optional(),
  last_run_at: z.string().nullable().optional(),
  updated_at: z.string().optional(),
});

type ScheduleKind = "interval" | "cron";

const INTERVAL_PRESETS: { seconds: number; label: string }[] = [
  { seconds: 900, label: "每 15 分钟" },
  { seconds: 3600, label: "每小时" },
  { seconds: 21600, label: "每 6 小时" },
  { seconds: 86400, label: "每天" },
];

const CRON_PRESETS: { cron: string; label: string }[] = [
  { cron: "0 9 * * *", label: "每天 09:00" },
  { cron: "0 9 * * 1-5", label: "工作日 09:00" },
  { cron: "0 */2 * * *", label: "每 2 小时" },
  { cron: "30 18 * * 1-5", label: "工作日 18:30" },
];

function formatWhen(iso?: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(+date)) return "";
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return `今天 ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `明天 ${time}`;
  return date.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function scheduleLabel(kind: ScheduleKind, interval: number, cron: string) {
  if (kind === "cron") {
    const preset = CRON_PRESETS.find((p) => p.cron === cron.trim());
    return preset ? preset.label : `Cron ${cron.trim() || "—"}`;
  }
  const preset = INTERVAL_PRESETS.find((p) => p.seconds === interval);
  if (preset) return preset.label;
  if (interval % 3600 === 0) return `每 ${interval / 3600} 小时`;
  if (interval % 60 === 0) return `每 ${interval / 60} 分钟`;
  return `每 ${interval} 秒`;
}

function focusChips(text: string) {
  return text
    .split(/[,，;；\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
}

export function AgentPatrolSection({
  agentId,
  agentName,
  manageable,
}: {
  agentId: string;
  agentName: string;
  manageable: boolean;
}) {
  const { workspace } = useTeam();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState("");
  const [focus, setFocus] = useState("");
  const [kind, setKind] = useState<ScheduleKind>("interval");
  const [interval, setInterval] = useState(3600);
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
  );
  const key = ["team", workspace.id, "agent-patrol", agentId] as const;
  const patrol = useQuery({
    queryKey: key,
    queryFn: () => request(workspace.id, `/agents/${agentId}/patrol`, PatrolSchema),
  });

  const syncForm = (data: z.infer<typeof PatrolSchema>) => {
    setEnabled(data.enabled);
    setRules(data.rules_prompt);
    setFocus(data.focus_prompt);
    setKind(data.schedule_kind || "interval");
    setInterval(data.interval_seconds || 3600);
    setCron(data.cron_expr || "0 9 * * 1-5");
    setTimezone(data.timezone || "Asia/Shanghai");
  };

  useEffect(() => {
    if (!patrol.data || edit) return;
    syncForm(patrol.data);
  }, [patrol.data, edit]);

  const save = useTeamAction(async () => {
    await request(
      workspace.id,
      `/agents/${agentId}/patrol`,
      PatrolSchema,
      {
        enabled,
        rules_prompt: rules.trim(),
        focus_prompt: focus.trim(),
        schedule_kind: kind,
        interval_seconds: interval,
        cron_expr: kind === "cron" ? cron.trim() : "",
        timezone: timezone.trim() || "Asia/Shanghai",
      },
      "PUT",
    );
    await queryClient.invalidateQueries({ queryKey: key });
    setEdit(false);
  });

  const openEdit = () => {
    save.reset();
    if (patrol.data) syncForm(patrol.data);
    setEdit(true);
  };

  const chips = useMemo(() => focusChips(patrol.data?.focus_prompt || ""), [patrol.data?.focus_prompt]);
  const data = patrol.data;
  const scheduleText = data
    ? scheduleLabel(data.schedule_kind, data.interval_seconds, data.cron_expr)
    : "";

  return (
    <section className="team-squad-section team-agent-patrol">
      <div className="team-squad-section-title">
        <h2>巡视</h2>
        {manageable && (
          <Action size="sm" aria-label="编辑巡视" onClick={openEdit}>
            <Pencil size={15} />
            {data?.enabled ? "编辑" : "配置"}
          </Action>
        )}
      </div>
      <Failure error={patrol.error} retry={() => void patrol.refetch()} />

      {patrol.isPending ? (
        <p className="team-squad-help" role="status">加载中…</p>
      ) : !data?.enabled ? (
        <div className="team-agent-patrol-empty">
          <p>未开启。按固定周期或 Cron 定时巡检，发现只进入「多想一步」，不会直接通知用户。</p>
          {manageable && (
            <button type="button" className="team-agent-patrol-start" onClick={openEdit}>
              <Radar size={14} />
              开启巡视
            </button>
          )}
        </div>
      ) : (
        <div className="team-agent-patrol-panel">
          <div className="team-agent-patrol-meta">
            <span className="team-agent-patrol-state" data-on="true">已开启</span>
            <span className="team-agent-patrol-schedule">
              <Clock3 size={13} aria-hidden="true" />
              {scheduleText}
            </span>
          </div>
          <dl className="team-agent-patrol-times">
            {data.next_run_at && (
              <div>
                <dt>下次</dt>
                <dd>{formatWhen(data.next_run_at)}</dd>
              </div>
            )}
            {data.last_run_at && (
              <div>
                <dt>上次</dt>
                <dd>{formatWhen(data.last_run_at)}</dd>
              </div>
            )}
            <div>
              <dt>时区</dt>
              <dd>{data.timezone || "Asia/Shanghai"}</dd>
            </div>
          </dl>
          {data.rules_prompt.trim() && (
            <p className="team-agent-patrol-rules">{data.rules_prompt.trim()}</p>
          )}
          {!!chips.length && (
            <ul className="team-agent-patrol-focus" aria-label="关注点">
              {chips.map((chip) => (
                <li key={chip}>{chip}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {edit && (
        <Modal
          title="巡视"
          subtitle={agentName}
          className="team-agent-patrol-dialog"
          onClose={() => {
            if (!save.isPending) setEdit(false);
          }}
        >
          <div className="team-agent-patrol-form">
            <label className="team-agent-patrol-switch">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>
                <strong>启用定时巡视</strong>
                <small>到点后按规则巡检；结果仅供「多想一步」使用</small>
              </span>
            </label>

            <div className="team-agent-patrol-block">
              <header>执行周期</header>
              <div className="team-agent-patrol-tabs" role="tablist" aria-label="调度方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "interval"}
                  className={kind === "interval" ? "is-active" : undefined}
                  onClick={() => setKind("interval")}
                >
                  固定间隔
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "cron"}
                  className={kind === "cron" ? "is-active" : undefined}
                  onClick={() => setKind("cron")}
                >
                  Cron 表达式
                </button>
              </div>
              {kind === "interval" ? (
                <>
                  <div className="team-agent-patrol-presets" role="group" aria-label="常用间隔">
                    {INTERVAL_PRESETS.map((preset) => (
                      <button
                        key={preset.seconds}
                        type="button"
                        aria-pressed={interval === preset.seconds}
                        onClick={() => setInterval(preset.seconds)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <Field label="自定义间隔（分钟，最少 5）">
                    <Input
                      type="number"
                      min={5}
                      step={5}
                      value={Math.round(interval / 60)}
                      onChange={(e) => {
                        const mins = Math.max(5, Number(e.target.value) || 5);
                        setInterval(mins * 60);
                      }}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <div className="team-agent-patrol-presets" role="group" aria-label="常用 Cron">
                    {CRON_PRESETS.map((preset) => (
                      <button
                        key={preset.cron}
                        type="button"
                        aria-pressed={cron.trim() === preset.cron}
                        onClick={() => setCron(preset.cron)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <Field label="Cron（五段）">
                    <Input
                      value={cron}
                      onChange={(e) => setCron(e.target.value)}
                      placeholder="0 9 * * 1-5"
                      spellCheck={false}
                    />
                  </Field>
                </>
              )}
              <Field label="时区">
                <Input
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="Asia/Shanghai"
                  spellCheck={false}
                />
              </Field>
            </div>

            <div className="team-agent-patrol-block">
              <header>巡视内容</header>
              <Field label="规则提示词">
                <Textarea
                  rows={4}
                  value={rules}
                  onChange={(e) => setRules(e.target.value)}
                  placeholder="描述该智能体每次巡视要检查什么、如何判断风险。"
                />
              </Field>
              <Field label="关注点">
                <Textarea
                  rows={2}
                  value={focus}
                  onChange={(e) => setFocus(e.target.value)}
                  placeholder="用逗号分隔，例如：发布风险、依赖阻塞、验收缺口"
                />
              </Field>
            </div>

            <Failure error={save.error} />
            <div className="team-agent-settings-actions">
              <Action onClick={() => setEdit(false)} disabled={save.isPending}>
                取消
              </Action>
              <Action
                primary
                disabled={
                  save.isPending ||
                  (enabled && !rules.trim() && !focus.trim()) ||
                  (enabled && kind === "cron" && !cron.trim())
                }
                onClick={() => save.mutate()}
              >
                保存
              </Action>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
