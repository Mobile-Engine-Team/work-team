import { z } from "zod";
import { request } from "../../workbench/api";

const GraphNodeSchema = z.object({
  id: z.string(),
  type: z.enum(["trigger", "notify", "run"]),
  config: z.record(z.string(), z.unknown()).default({}),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});

const GraphSchema = z.object({
  nodes: z.array(GraphNodeSchema).default([]),
  edges: z.array(z.object({ from: z.string(), to: z.string() })).default([]),
});

export const AutomationSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  squad_id: z.string(),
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
    squad_id: string;
    title: string;
    graph_json: RelayGraph;
    enabled?: boolean;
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

export const TRIGGER_OPTIONS = [
  { value: "room.message_created", label: "群新消息" },
  { value: "comment.created", label: "任务新评论" },
  { value: "issue.status_changed", label: "状态变更" },
  { value: "issue.assignee_changed", label: "负责人变更" },
  { value: "task.completed", label: "执行成功" },
  { value: "task.failed", label: "执行失败" },
  { value: "schedule.at", label: "定时 · 指定时刻" },
  { value: "schedule.every", label: "定时 · 周期" },
  { value: "schedule.cron", label: "定时 · Cron" },
] as const;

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
            config: { subject_type: "squad_leader", prompt: "", agent_id: "" },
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
  const a = graph.nodes.find((n) => n.type === "notify" || n.type === "run");
  if (!a) return "未配置动作";
  if (a.type === "notify") return "通知成员";
  if (String(a.config.subject_type) === "squad_leader") return "请求小队队长执行";
  return "请求智能体执行";
}
