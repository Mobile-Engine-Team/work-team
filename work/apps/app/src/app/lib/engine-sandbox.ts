import { z } from "zod";

// SDK 0.1.2 的 HTTP 合同；响应在边界校验，不将未知状态误报为受保护。
const sandboxFailureSchema = z.object({
  instanceId: z.string(), attemptId: z.string(), epoch: z.number().int().nonnegative(),
  stage: z.string(), reason: z.string(), outcome: z.enum(["failed", "unknown"]),
  message: z.string().optional(), grpcCode: z.number().int().optional(), grpcDetails: z.string().optional(),
  workerId: z.string().optional(), sessionID: z.string().optional(), requestId: z.string().optional(),
});
export const sandboxStatusSchema = z.object({
  instanceId: z.string(), supported: z.boolean(), enabled: z.boolean(), effective: z.boolean(),
  connection: z.object({ state: z.enum(["unavailable", "connecting", "ready", "closed"]), epoch: z.number().int().nonnegative(), failure: sandboxFailureSchema.optional() }),
  exceptions: z.array(z.object({ type: z.string(), message: z.string(), timestamp: z.number().int() })),
});
export const sandboxSnapshotSchema = z.object({
  instanceId: z.string(), sessionID: z.string(), revision: z.number().int().nonnegative(),
  state: z.enum(["idle", "preparing", "ready", "unavailable", "closed"]), submitted: z.number().int().nonnegative(),
  failure: sandboxFailureSchema.optional(),
  pending: z.array(z.object({
    approvalId: z.string(), token: z.string(), path: z.string(), operation: z.string(),
    dstPath: z.string().optional(),
    hitType: z.string().optional(),
    timestamp: z.number().int().optional(), taskId: z.string().optional(),
    process: z.object({ processId: z.number().int().positive(), processName: z.string(), processPath: z.string() }),
    parentProcess: z.object({ processId: z.number().int().positive(), processName: z.string(), processPath: z.string().optional() }).optional(),
    timeout: z.object({ kind: z.enum(["infinite", "seconds", "unknown"]), seconds: z.number().int().positive().optional() }),
  })),
});
const pathSchema = z.object({ path: z.string().min(1), source: z.enum(["builtin", "user", "server"]).optional() });
/** 全局黑名单分操作处置：read 用 pass/approve/deny，其余三键用 allow/approve/deny；缺省键由引擎按默认值返回。 */
export const sandboxBlacklistDispositionsSchema = z.object({
  read: z.enum(["pass", "approve", "deny", "UNKNOWN"]),
  write: z.enum(["allow", "approve", "deny", "UNKNOWN"]),
  delete: z.enum(["allow", "approve", "deny", "UNKNOWN"]),
  other: z.enum(["allow", "approve", "deny", "UNKNOWN"]),
});
export const sandboxBlacklistDispositionsInputSchema = z.object({
  read: z.enum(["pass", "approve", "deny"]),
  write: z.enum(["allow", "approve", "deny"]),
  delete: z.enum(["allow", "approve", "deny"]),
  other: z.enum(["allow", "approve", "deny"]),
});
export const sandboxPolicySchema = z.object({
  os: z.enum(["WINDOWS", "CHINAOS"]),
  controlMode: z.enum(["ENFORCE", "AUDIT", "BLOCK", "UNKNOWN"]),
  approvalTimeoutSeconds: z.union([z.number().int().nonnegative(), z.literal("UNKNOWN")]),
  approvalTimeoutDecision: z.enum(["DENY", "ALLOW", "UNKNOWN"]),
  // 旧引擎没有该字段：保留可选，由界面按“不支持分操作处置”处理，不能按默认值猜测。
  blacklistDispositions: sandboxBlacklistDispositionsSchema.optional(),
  blacklist: z.array(pathSchema), whitelist: z.array(pathSchema),
});
export const sandboxPolicyInputSchema = sandboxPolicySchema.omit({ os: true }).extend({
  controlMode: z.enum(["ENFORCE", "AUDIT", "BLOCK"]),
  approvalTimeoutSeconds: z.union([z.literal(0), z.number().int().min(30)]),
  approvalTimeoutDecision: z.enum(["DENY", "ALLOW"]),
  blacklistDispositions: sandboxBlacklistDispositionsInputSchema.optional(),
});
export const sandboxDecisionSourceSchema = z.object({
  actor: z.enum(["user", "host"]),
  reason: z.string().min(1).max(128).optional(),
}).strict();
export type SandboxDecisionSource = z.infer<typeof sandboxDecisionSourceSchema>;
/**
 * 沙箱审计历史（SDK 0.1.2 起由引擎自身提供，GET /global/sandbox/audit/records）：
 * 一条记录＝一次审批或一条不弹审批窗的文件判定；同一审批的选择、提交结果与最终处置合并成一条（revision 递增）。
 * 时间是 Unix 毫秒；`occurredAt` 由沙箱给出、可能缺失，展示时回落到 `receivedAt`。
 */
export const sandboxAuditRecordSchema = z.object({
  id: z.string(), revision: z.number().int().positive(),
  capability: z.literal("file"), kind: z.enum(["approval", "audit"]),
  instanceId: z.string(), epoch: z.number().int().nonnegative(), taskId: z.string(),
  approvalId: z.string().optional(), sessionID: z.string().optional(), directory: z.string().optional(),
  processId: z.number().int().positive(), path: z.string(),
  dstPath: z.string().optional(),
  operation: z.string().nullable(),
  hitType: z.string().optional(),
  decisionSource: sandboxDecisionSourceSchema.optional(),
  controlMode: z.enum(["ENFORCE", "AUDIT", "BLOCK", "UNKNOWN"]),
  modeSource: z.enum(["sandbox", "sdkSnapshot", "unknown"]),
  actor: z.enum(["user", "sdk", "sandbox"]),
  // 1028 起引擎把 reason 从固定枚举放成自由字符串；未知取值不能让整页审计解析失败。
  reason: z.string().optional(),
  choice: z.enum(["trustOnce", "trustFile", "trustDir", "deny"]).optional(),
  outcome: z.enum(["accepted", "failed", "unknown"]).optional(),
  state: z.enum(["pending", "awaitingResult", "resolved", "unconfirmed"]),
  result: z.enum(["allow", "block"]).nullable(),
  occurredAt: z.number().int().nonnegative().nullable(), receivedAt: z.number().int().nonnegative(),
  decidedAt: z.number().int().nonnegative().optional(), resolvedAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative(),
});
export const sandboxAuditPageSchema = z.object({
  items: z.array(sandboxAuditRecordSchema),
  nextCursor: z.string().optional(),
  matched: z.number().int().nonnegative(),
  summary: z.object({
    total: z.number().int().nonnegative(), allowed: z.number().int().nonnegative(), blocked: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(), unconfirmed: z.number().int().nonnegative(),
  }),
  incomplete: z.boolean(),
});
export type SandboxStatus = z.infer<typeof sandboxStatusSchema>;
export type SandboxSnapshot = z.infer<typeof sandboxSnapshotSchema>;
export type SandboxPolicy = z.infer<typeof sandboxPolicySchema>;
export type SandboxPolicyInput = z.infer<typeof sandboxPolicyInputSchema>;
export type SandboxBlacklistDispositions = z.infer<typeof sandboxBlacklistDispositionsSchema>;
export type SandboxBlacklistDispositionsInput = z.infer<typeof sandboxBlacklistDispositionsInputSchema>;
export type SandboxAuditRecord = z.infer<typeof sandboxAuditRecordSchema>;
export type SandboxAuditPage = z.infer<typeof sandboxAuditPageSchema>;
export type SandboxAuditMode = SandboxAuditRecord["controlMode"];
export type SandboxAuditResultFilter = "allow" | "block" | "pending" | "unconfirmed";
export type SandboxAuditQuery = {
  controlMode?: SandboxAuditMode; result?: SandboxAuditResultFilter; sessionID?: string; directory?: string;
  from?: number; to?: number; limit?: number; cursor?: string;
};
export type SandboxDecision = "trustOnce" | "trustFile" | "trustDir" | "deny";

export function createSandboxClient(fetchImpl: typeof fetch, baseUrl: string, headers: Record<string, string>, directory?: string) {
  const toolsBySession = new Map<string, Record<string, boolean>>();
  async function request(path: string, method = "GET", body?: unknown, sessionDirectory = directory, namespace = "/sandbox") {
    const requestHeaders = new Headers(headers);
    if (sessionDirectory) requestHeaders.set("x-opencode-directory", encodeURIComponent(sessionDirectory));
    if (body !== undefined) requestHeaders.set("Content-Type", "application/json");
    const url = new URL(`${baseUrl.replace(/\/$/, "")}${namespace}${path}`);
    // Coder 已移除旧目录头；查询参数同时适用于服务端代理和直接 SDK 连接。
    if (sessionDirectory) url.searchParams.set("directory", sessionDirectory);
    const response = await fetchImpl(url.toString(), {
      method, headers: requestHeaders, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (path === "/status" && response.status === 404) return null;
    if (!response.ok) throw new Error(`沙箱请求失败（${response.status}）`);
    return response.json();
  }
  return {
    stageTools(sessionID: string, tools: Record<string, boolean>) { toolsBySession.set(sessionID, tools); },
    tools(sessionID: string) { return toolsBySession.get(sessionID); },
    async status() { const data = await request("/status"); return data === null ? null : sandboxStatusSchema.parse(data); },
    async snapshot(sessionID: string, sessionDirectory?: string) {
      return sandboxSnapshotSchema.parse(await request(`/session/${encodeURIComponent(sessionID)}`, "GET", undefined, sessionDirectory));
    },
    async reply(
      sessionID: string,
      approvalId: string,
      token: string,
      decision: SandboxDecision,
      sessionDirectory?: string,
      decisionSource?: SandboxDecisionSource,
    ) {
      return z.object({ result: z.enum(["accepted", "inactive"]), snapshot: sandboxSnapshotSchema }).parse(
        await request(
          `/session/${encodeURIComponent(sessionID)}/approval/${encodeURIComponent(approvalId)}`,
          "POST",
          { token, decision, ...(decisionSource ? { decisionSource } : {}) },
          sessionDirectory,
        ));
    },
    async saveEnabled(enabled: boolean) {
      return z.object({ saved: z.boolean(), effective: z.boolean(), restartRequired: z.boolean() }).parse(await request("/enabled", "PUT", { enabled }));
    },
    async policy() { return sandboxPolicySchema.parse(await request("/policy")); },
    async savePolicy(input: z.infer<typeof sandboxPolicyInputSchema>) {
      return z.object({ result: z.enum(["saved", "failed", "unknown", "saved_refresh_failed"]), policy: sandboxPolicySchema.optional() })
        .parse(await request("/policy", "PUT", sandboxPolicyInputSchema.parse(input)));
    },
    // 审计历史由引擎提供（GET /global/sandbox/audit/records），不在 /sandbox 命名空间内，鉴权与其他 SDK 请求相同。
    async audit(query: SandboxAuditQuery = {}) {
      const params = new URLSearchParams();
      if (query.controlMode) params.set("controlMode", query.controlMode);
      if (query.result) params.set("result", query.result);
      if (query.sessionID) params.set("sessionID", query.sessionID);
      if (query.directory) params.set("directory", query.directory);
      if (query.from !== undefined) params.set("from", String(query.from));
      if (query.to !== undefined) params.set("to", String(query.to));
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      if (query.cursor) params.set("cursor", query.cursor);
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      const response = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/global/sandbox/audit/records${suffix}`, { headers: new Headers(headers) });
      if (!response.ok) throw new Error(`沙箱审计日志读取失败（${response.status}）`);
      return sandboxAuditPageSchema.parse(await response.json());
    },
  };
}
export type SandboxClient = ReturnType<typeof createSandboxClient>;
