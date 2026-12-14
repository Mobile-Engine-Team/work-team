import { z } from "zod";

export const blueprintContractSchema = z.object({
  title: z.string(), requirements: z.string(), assignee_type: z.string(), assignee_id: z.string(), due_date: z.string(),
});
export const blueprintNodeSchema = blueprintContractSchema.extend({
  id: z.string(), issue_id: z.string(), position: z.object({ x: z.number(), y: z.number() }),
  baseline: blueprintContractSchema.extend({ description: z.string(), status: z.string(), project_id: z.string() }).optional(),
});
export const blueprintEdgeSchema = z.object({ id: z.string(), from: z.string(), to: z.string(), handoff: z.string(), requires_delivery: z.boolean().optional() });
export const blueprintGraphSchema = z.object({ schema_version: z.literal(1), nodes: z.array(blueprintNodeSchema), edges: z.array(blueprintEdgeSchema) });
export const blueprintDraftSchema = z.object({ project_id: z.string(), base_version: z.number(), revision: z.number(), status: z.string(), graph: blueprintGraphSchema, updated_by: z.string(), updated_at: z.string() });
export const blueprintVersionSchema = z.object({ id: z.string(), number: z.number(), graph: blueprintGraphSchema, reason: z.string(), published_by: z.string(), created_at: z.string() });
export const blueprintPreviewSchema = z.object({ automatic_agent_count: z.number().optional(), version: z.number(), graph: blueprintGraphSchema, changes: z.array(z.object({ node_id: z.string(), kind: z.string(), title: z.string() })) });
export const projectTopicSchema = z.object({ conclusion_confirmed_at:z.string().catch(""), conclusion_cutoff:z.string().catch(""), discussion_issue_id:z.string().catch(""), conclusion_revision:z.number().catch(0), conclusion_draft:z.string().catch(""),draft_revision:z.number().catch(0), id: z.string(), title: z.string(), status: z.string(), conclusion: z.string(), issue_ids: z.array(z.string()), created_by: z.string(), created_at: z.string() });
export const projectMessageSchema = z.object({ id: z.string(), content: z.string(), created_by: z.string(), created_at: z.string() });
export type BlueprintNode = z.infer<typeof blueprintNodeSchema>;
export type BlueprintEdge = z.infer<typeof blueprintEdgeSchema>;
export type BlueprintGraph = z.infer<typeof blueprintGraphSchema>;
export type BlueprintDraft = z.infer<typeof blueprintDraftSchema>;
export type BlueprintVersion = z.infer<typeof blueprintVersionSchema>;
export type BlueprintPreview = z.infer<typeof blueprintPreviewSchema>;
export type ProjectTopic = z.infer<typeof projectTopicSchema>;
export type ProjectMessage = z.infer<typeof projectMessageSchema>;
export interface PublishBlueprintRequest { expected_revision: number; base_version: number; request_id: string; reason: string }
export const planningChangeSchema = z.object({ id: z.string(), kind: z.string(), reason: z.string(), node: blueprintNodeSchema.optional(), edge: blueprintEdgeSchema.optional(), target: z.string().optional() });
export const planningRequestSchema = z.object({ private:z.boolean().optional(), topic_id:z.string().catch(""), purpose:z.string().catch("blueprint"),conclusion_draft:z.string().nullable().catch(null), id: z.string(), agent_id: z.string(), run_id: z.string().nullable(), base_revision: z.number(), status: z.string(), result: z.object({ schema_version: z.literal(1), changes: z.array(planningChangeSchema), questions: z.array(z.string()).nullable() }).nullable(), error: z.string().nullable(), applied: z.array(z.string()).nullable(), created_at: z.string() });
export const projectStartItemSchema = z.object({ assignee_id: z.string().catch(""), assignee_type: z.string().catch(""), predecessor_ids: z.array(z.string()).catch([]), issue_id: z.string(), title: z.string(), input_hash: z.string(), reason: z.string(), task_id: z.string(), status: z.string() });
export type PlanningRequest = z.infer<typeof planningRequestSchema>;
export type ProjectStartItem = z.infer<typeof projectStartItemSchema>;

export const topicFollowupSchema=z.object({assignee_id:z.string().catch(""),assignee_type:z.string().catch(""),due_date:z.string().catch(""),implemented:z.boolean().catch(false),id:z.string(),kind:z.string(),issue_id:z.string(),title:z.string(),status:z.string(),revision:z.number(),conclusion:z.string(),description:z.string(),created_at:z.string()});
export type TopicFollowup=z.infer<typeof topicFollowupSchema>;
const planningTaskContextSchema=z.object({title:z.string(),description:z.string(),status:z.string()});
export const planningInputSchema=z.object({purpose:z.string(),topic_id:z.string(),topic_title:z.string(),confirmed_conclusion:z.string(),conclusion_revision:z.number(),live_tasks:z.record(z.string(),planningTaskContextSchema),scope:z.string(),materials:z.string(),related_tasks:z.array(planningTaskContextSchema),goal:z.string(),instructions:z.string(),graph:blueprintGraphSchema,selected_nodes:z.array(z.string()).nullable(),messages:z.array(z.string()),input_hash:z.string()});
export type PlanningInput=z.infer<typeof planningInputSchema>;
export interface PlanningOptions { agent_id:string;expected_revision:number;request_id:string;instructions:string;materials?:string;selected_nodes:string[];topic_id:string;purpose?:string;scope?:string;context_confirmed?:boolean;conclusion_revision?:number;input_hash?:string;preview?:boolean;private?:boolean }
