import { z } from "zod";
import { request } from "../../workbench/api";

const GraphNodeSchema = z.object({
  id: z.string(),
  type: z.enum(["trigger", "notify", "run", "wait"]),
  config: z.record(z.string(), z.unknown()).default({}),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});

const GraphSchema = z.object({
  nodes: z.array(GraphNodeSchema).default([]),
  edges: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        when: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
});

export const AutomationSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  squad_id: z.string().optional().default(""),
  title: z.string(),
  enabled: z.boolean(),
  graph_json: z.unknown(),
  created_by: z.string(),
  revision: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type RelayGraph = z.infer<typeof GraphSchema>;
export type RelayNode = z.infer<typeof GraphNodeSchema>;
export type Automation = Omit<z.infer<typeof AutomationSchema>, "graph_json"> & {
  graph_json: RelayGraph;
};

const ListSchema = z.object({ automations: z.array(AutomationSchema).default([]) });
const RunsSchema = z.object({
  runs: z
    .array(
      z.object({
        id: z.string(),
        status: z.string(),
        skip_reason: z.string().optional().default(""),
        created_at: z.string(),
        finished_at: z.string().nullable().optional(),
      }),
    )
    .default([]),
});

function normalizeGraph(raw: unknown): RelayGraph {
  if (raw && typeof raw === "object" && "nodes" in (raw as object)) {
    const parsed = GraphSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return { nodes: [], edges: [] };
}

export async function listAutomations(ws: string, squad?: string) {
  const q = squad ? `?squad=${encodeURIComponent(squad)}` : "";
  const data = await request(ws, `/relay/automations${q}`, ListSchema);
  return data.automations.map((a) => ({ ...a, graph_json: normalizeGraph(a.graph_json) }));
}

export async function getAutomation(ws: string, id: string) {
  const a = await request(ws, `/relay/automations/${id}`, AutomationSchema);
  return { ...a, graph_json: normalizeGraph(a.graph_json) };
}

export async function createAutomation(
  ws: string,
  body: {
    title: string;
    graph_json: RelayGraph;
    enabled?: boolean;
    squad_id?: string;
  },
) {
  const a = await request(ws, "/relay/automations", AutomationSchema, body);
  return { ...a, graph_json: normalizeGraph(a.graph_json) };
}

export async function updateAutomation(
  ws: string,
  id: string,
  body: { title?: string; enabled?: boolean; graph_json?: RelayGraph; revision: number },
) {
  const a = await request(ws, `/relay/automations/${id}`, AutomationSchema, body, "PUT");
  return { ...a, graph_json: normalizeGraph(a.graph_json) };
}

export async function deleteAutomation(ws: string, id: string) {
  return request(ws, `/relay/automations/${id}`, z.object({ id: z.string() }), undefined, "DELETE");
}

export async function listRuns(ws: string, id: string) {
  return request(ws, `/relay/automations/${id}/runs`, RunsSchema);
}

export type TriggerCategory = "群聊" | "任务" | "执行" | "定时";

export const TRIGGER_OPTIONS: {
  value: string;
  label: string;
  category: TriggerCategory;
  hint: string;
}[] = [
  { value: "room.message_created", label: "群新消息", category: "群聊", hint: "群里出现新消息时" },
  { value: "room.member_joined", label: "新人入群", category: "群聊", hint: "有人加入群聊时" },
  { value: "issue.created", label: "任务创建", category: "任务", hint: "新建任务时" },
  { value: "comment.created", label: "任务新评论", category: "任务", hint: "任务下新增评论" },
  { value: "issue.status_changed", label: "状态变更", category: "任务", hint: "任务状态变化" },
  { value: "issue.assignee_changed", label: "负责人变更", category: "任务", hint: "任务负责人变化" },
  { value: "task.completed", label: "执行成功", category: "执行", hint: "智能体任务完成" },
  { value: "task.failed", label: "执行失败", category: "执行", hint: "智能体任务失败" },
  { value: "schedule.at", label: "指定时刻", category: "定时", hint: "一次性定时" },
  { value: "schedule.every", label: "周期", category: "定时", hint: "每隔 N 秒" },
  { value: "schedule.cron", label: "Cron", category: "定时", hint: "Cron 表达式" },
];

export const TRIGGER_CATEGORIES: TriggerCategory[] = ["群聊", "任务", "执行", "定时"];

export const CONTEXT_VARS = [
  { key: "room_title", label: "群名称" },
  { key: "user_id", label: "入群用户" },
  { key: "actor_id", label: "触发者" },
  { key: "content", label: "触发正文" },
  { key: "title", label: "任务标题" },
  { key: "status", label: "状态" },
  { key: "recent_messages", label: "群近期消息" },
  { key: "issue_id", label: "任务 ID" },
  { key: "parent_issue_id", label: "等待前的父任务 ID" },
  { key: "room_id", label: "群 ID" },
] as const;

export const WAIT_EVENT_OPTIONS = TRIGGER_OPTIONS.filter(
  (o) => o.category !== "定时",
);

export function isScheduleEvent(event: string) {
  return event === "schedule.at" || event === "schedule.every" || event === "schedule.cron";
}

export function emptyGraph(kind: "run" | "notify" = "run"): RelayGraph {
  return {
    nodes: [
      {
        id: "t1",
        type: "trigger",
        config: { event: "room.message_created", keyword: "" },
        position: { x: 80, y: 120 },
      },
      kind === "run"
        ? {
            id: "a1",
            type: "run",
            config: {
              subject_type: "agent",
              prompt: "",
              agent_id: "",
              include_history: "true",
            },
            position: { x: 420, y: 120 },
          }
        : {
            id: "a1",
            type: "notify",
            config: { member_id: "", message: "" },
            position: { x: 420, y: 120 },
          },
    ],
    edges: [{ from: "t1", to: "a1" }],
  };
}

export function triggerSummary(graph: RelayGraph): string {
  const t = graph.nodes.find((n) => n.type === "trigger");
  if (!t) return "未配置触发";
  const event = String(t.config.event || "");
  const label = TRIGGER_OPTIONS.find((o) => o.value === event)?.label || event || "触发";
  if (event === "schedule.at") return `${label} · ${String(t.config.at || "")}`;
  if (event === "schedule.every") return `${label} · 每 ${String(t.config.every_seconds || "")}s`;
  if (event === "schedule.cron") return `${label} · ${String(t.config.cron || "")}`;
  const kw = String(t.config.keyword || "").trim();
  return kw ? `${label} · 含「${kw}」` : label;
}

export function actionSummary(graph: RelayGraph): string {
  const kinds = new Set(graph.nodes.map((n) => n.type));
  const parts: string[] = [];
  if (kinds.has("run")) parts.push("请求执行");
  if (kinds.has("notify")) parts.push("通知");
  if (kinds.has("wait")) parts.push("等待续跑");
  return parts.length ? parts.join(" · ") : "未配置动作";
}
