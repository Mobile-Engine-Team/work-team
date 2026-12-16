import { z } from "zod";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { sourceDigest } from "./context-prompt-core.js";
import { pruneWindow, type MessagePart, type WindowMessage } from "./compaction-pruner-core.js";
import { fixedReadView, readResultPage, toolResultHash } from "./tool-result-read-core.js";
import { ToolResultStore, toolResultDigest, TOOL_RESULT_RETENTION_MS, type ToolResultMode, type ToolResultRecord } from "./tool-result-store.js";
import { COMPACTION_MATERIALS_VERSION, COMPACTION_MATERIALS_SCAN, permitsReadMaterials, renderReadMaterials, type ReadReceipt } from "./compaction-checkpoint-core.js";

type ReadResult<T> = { data?: T; response?: { headers: { get(name: string): string | null } } };
// 参数形状对齐引擎注入的 SDK v2 client：session 方法用顶层 `sessionID`，signal 走第二个
// options 参数；`config.get` 无 path 参数，options 仍是第一个参数。旧式嵌套 `{ path, signal }`
// 会静默打 400（2026-11-04 修复）。
type SessionParams = { sessionID: string; directory?: string };
type SessionReadOptions = { signal?: AbortSignal };
type ToolResultSessionInfo = {
  id: string; directory: string; parentID?: string; revert?: unknown;
  metadata?: Record<string, unknown>; permission?: unknown;
};
export type ToolResultClient = {
  session: {
    get(params: SessionParams, options?: SessionReadOptions): Promise<ReadResult<ToolResultSessionInfo>>;
    messages(params: SessionParams, options?: SessionReadOptions): Promise<ReadResult<WindowMessage[]>>;
  };
  config: { get(options?: { signal?: AbortSignal }): Promise<ReadResult<{ compaction?: { prune?: boolean }; permission?: unknown; agent?: unknown; tools?: unknown }>> };
};
type Call = { sessionID: string; tool: string; callID?: string };
type ReadContext = { sessionID?: string; ask?: (input: { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> }) => Promise<void> };
type Options = {
  store: ToolResultStore; client: ToolResultClient; worktree: string; mode?: ToolResultMode;
  account: () => Promise<string>; now?: () => number; diagnostic?: (reason: string) => void; summaryMaterials?: boolean;
};
const readArgs = z.object({ result_id: z.string().regex(/^[a-f0-9]{64}$/), version: z.string().regex(/^[a-f0-9]{64}$/), cursor: z.number().int().min(0).default(0) });
const firstDigest = (message: WindowMessage) => toolResultDigest(JSON.stringify([message.info.id, message.info.agent, sourceDigest(message)]));
function identity(message: WindowMessage, part: MessagePart) {
  return Boolean(message.info.id && message.info.sessionID && message.info.role === "assistant" && part.id && part.callID &&
    part.sessionID === message.info.sessionID && part.messageID === message.info.id);
}
function matches(record: ToolResultRecord, message: WindowMessage, part: MessagePart) {
  return identity(message, part) && message.info.id === record.messageID && part.id === record.partID &&
    part.callID === record.callID && part.tool === record.tool;
}

export function createToolResultController(options: Options) {
  const { store, client } = options;
  // 只是 before→after 的一次性能力，不承担历史/策略恢复；重启后的 pending 永久不再适配。
  const pending = new Map<string, ToolResultRecord>();
  const seen = new Set<string>();
  const key = (call: Call) => JSON.stringify([call.sessionID, call.callID]);
  const diagnose = (reason: string) => options.diagnostic?.(reason);
  const now = options.now ?? Date.now;
  async function safe(action: () => Promise<void>) {
    try { await action(); } catch (error) {
      diagnose(error instanceof Error && /^tool_result_[a-z_]+$/.test(error.message) ? error.message : "tool_result_unavailable");
    }
  }
  async function history(sessionID: string) {
    const [session, messages, config, account] = await Promise.all([
      client.session.get({ sessionID }, { signal: AbortSignal.timeout(10000) }),
      client.session.messages({ sessionID }, { signal: AbortSignal.timeout(10000) }),
      client.config.get({ signal: AbortSignal.timeout(10000) }), options.account(),
    ]);
    const info = session.data, rows = messages.data;
    if (!info || info.id !== sessionID || info.parentID || info.revert || (info.metadata && Object.keys(info.metadata).length) ||
      directoryComparisonKey(info.directory) !== store.scope || !rows || !config.data || config.data.compaction?.prune || !account ||
      /rel=["']?next/.test(messages.response?.headers.get("link") ?? "")) throw new Error("tool_result_unsupported");
    const ids = rows.map(row => row.info.id);
    if (ids.some(id => !id) || new Set(ids).size !== ids.length || rows.some(row => row.info.sessionID !== sessionID ||
      row.parts?.some(part => part.state?.time?.compacted !== undefined))) throw new Error("tool_result_history_invalid");
    return { rows, account: toolResultDigest(account), config: config.data, sessionPermission: info.permission };
  }
  async function active(sessionID: string) {
    const strategy = await store.strategy(sessionID);
    if (!strategy) return;
    const current = await history(sessionID);
    if (strategy.account !== current.account) throw new Error("tool_result_account_changed");
    if (now() >= strategy.expiresAt) throw new Error("tool_result_access_expired");
    if (firstDigest(current.rows[0] ?? { info: { role: "unknown" } }) !== strategy.firstDigest) throw new Error("tool_result_first_message_changed");
    return { ...current, strategy };
  }
  function findCall(rows: WindowMessage[], call: Call) {
    const found = rows.flatMap(message => (message.parts ?? []).filter(part => part.type === "tool" && part.callID === call.callID)
      .map(part => ({ message, part })));
    if (found.length !== 1 || !identity(found[0].message, found[0].part) || found[0].part.tool !== call.tool) return;
    return found[0];
  }
  function sameResult(record: ToolResultRecord, part: MessagePart): boolean {
    const state = part.state, path = state?.input?.filePath;
    return Boolean(state && typeof state.output === "string" && typeof path === "string" && record.path &&
      toolResultHash(state) === record.resultHash && toolResultDigest(state.output) === record.sourceHash &&
      toolResultDigest(JSON.stringify(state.input)) === record.argsDigest &&
      directoryComparisonKey(path) === directoryComparisonKey(record.path) && relative(options.worktree, path) === record.permissionPattern);
  }
  return {
    async submitted(message: WindowMessage) {
      if (!options.mode || !message.info.id || !message.info.sessionID || message.info.role !== "user" ||
        !message.info.agent || ["compaction", "summary", "title"].includes(message.info.agent) || !message.parts?.length) return;
      // 精确登记发生在首条人工输入保存之前；已有会话（包括空壳恢复不明来源）不按 transform 追认。
      const parts = z.array(z.object({ id: z.string(), messageID: z.literal(message.info.id), sessionID: z.literal(message.info.sessionID),
        type: z.enum(["text", "file", "agent"]), synthetic: z.literal(false).optional(), ignored: z.literal(false).optional() }).passthrough()).safeParse(message.parts);
      if (!parts.success || !parts.data.some(part => part.type === "file" ||
        (part.type === "text" && typeof part.text === "string" && part.text.trim()))) return;
      await safe(async () => {
        const sessionID = message.info.sessionID!;
        if (await store.strategy(sessionID)) return;
        const current = await history(sessionID);
        if (current.rows.length) return;
        await store.enroll({ version: 1, scope: store.scope, sessionID, account: current.account, mode: options.mode!,
          ...(options.summaryMaterials && options.mode !== "B-N" ? { summaryMaterials: COMPACTION_MATERIALS_VERSION } : {}),
          firstMessage: message.info.id!, firstDigest: firstDigest(message), expiresAt: now() + TOOL_RESULT_RETENTION_MS });
      });
    },
    async before(call: Call, args: Record<string, unknown>) {
      if (call.tool !== "read" || !call.callID) return;
      const callKey = key(call);
      if (seen.has(callKey)) return;
      // 有界进程能力：达到上限停止新增，已有固定视图照常重放。
      if (seen.size >= 4096) { diagnose("tool_result_process_quota"); return; }
      seen.add(callKey);
      await safe(async () => {
        const current = await active(call.sessionID);
        if (!current || current.strategy.mode === "B-N") return;
        const found = findCall(current.rows, call);
        if (!found || found.part.state?.status !== "running" ||
          JSON.stringify(found.part.state.input) !== JSON.stringify(args)) return;
        const record: ToolResultRecord = { version: 1, sessionID: call.sessionID, messageID: found.message.info.id!,
          partID: found.part.id!, callID: call.callID!, tool: "read", argsDigest: toolResultDigest(JSON.stringify(args)), decision: "pending" };
        if (await store.claim(record)) pending.set(callKey, record);
      });
    },
    async after(call: Call & { args: Record<string, unknown> }, output: { output?: string; title?: string; metadata?: Record<string, unknown>; attachments?: unknown[] }) {
      const callKey = key(call), record = pending.get(callKey);
      pending.delete(callKey); // 先消费；重复 after、写盘失败及重启均不能重做。
      if (!record || record.argsDigest !== toolResultDigest(JSON.stringify(call.args))) return;
      await safe(async () => {
        const current = await active(call.sessionID);
        const found = current && findCall(current.rows, call);
        if (!found || !matches(record, found.message, found.part) || found.part.state?.status !== "running") return;
        const state = { input: call.args, ...output };
        const view = fixedReadView(state, store.resultID(record), options.worktree);
        if (!view || typeof output.output !== "string") return;
        // 只验证路径身份，不重读文件内容。符号链接可能需要另一条 external_directory 权限，首期不适配。
        if (directoryComparisonKey(await realpath(view.path)) !== directoryComparisonKey(view.path)) return;
        const original = view.text === output.output;
        await store.publish({ ...record, decision: "fixed", sourceHash: toolResultDigest(output.output), resultHash: toolResultHash(state),
          original, ...(original ? {} : { modelText: view.text }), modelHash: toolResultDigest(view.text), path: view.path, permissionPattern: view.permissionPattern });
      });
    },
    async project(messages: WindowMessage[], preserved: ReadonlySet<MessagePart> = new Set()) {
      const exempt = new Set(preserved);
      let whole = false;
      await safe(async () => {
        const sessions = new Set(messages.map(message => message.info.sessionID));
        if (sessions.size !== 1 || sessions.has(undefined)) return;
        const sessionID = messages[0]?.info.sessionID;
        if (!sessionID) return;
        const current = await active(sessionID);
        if (!current) return;
        // 摘要 head 是全历史子集；不能凭空补回前置过滤移除的 part 或 output。
        const saved = new Map(current.rows.map(row => [row.info.id, row]));
        const windowIDs = messages.map(row => row.info.id);
        if (new Set(windowIDs).size !== messages.length || messages.some(row => !row.info.id || !saved.has(row.info.id) ||
          new Set(row.parts?.map(part => part.id)).size !== row.parts?.length ||
          row.parts?.some(part => part.type === "tool" && (!identity(row, part) || part.state?.time?.compacted !== undefined)))) return;
        const changes: Array<{ index: number; p: number; part: MessagePart; record: ToolResultRecord }> = [];
        for (let index = 0; index < messages.length; index++) {
          const message = messages[index], original = saved.get(message.info.id);
          for (let p = 0; p < (message.parts?.length ?? 0); p++) {
            const part = message.parts?.[p];
            if (!part || part.type !== "tool" || part.tool !== "read" || part.state?.status !== "completed" || part.state.time?.compacted !== undefined ||
              !identity(message, part)) continue;
            pending.delete(key({ sessionID, callID: part.callID, tool: part.tool ?? "" }));
            const savedParts = original?.parts?.filter(item => item.id === part.id && item.callID === part.callID);
            if (savedParts?.length !== 1 || !savedParts[0].state || toolResultHash(savedParts[0].state) !== toolResultHash(part.state)) continue;
            const id = store.resultID({ sessionID, messageID: message.info.id!, partID: part.id!, callID: part.callID! });
            const record = await store.read(sessionID, id).catch(() => { diagnose("tool_result_view_corrupt"); return undefined; });
            if (!record) diagnose("tool_result_record_missing");
            if (record?.decision !== "fixed" || !matches(record, message, part) || !sameResult(record, part)) {
              if (record?.decision === "fixed") diagnose("tool_result_source_changed");
              continue;
            }
            changes.push({ index, p, part, record });
          }
        }
        // 所有异步读取完成后再提交请求副本；等待中换账户、撤回、过滤或原输出更新不能被旧候选覆盖。
        const fresh = await active(sessionID);
        if (!fresh || fresh.strategy.mode !== current.strategy.mode) return;
        whole = fresh.strategy.mode !== "B-L";
        for (const { index, p, part, record } of changes) {
          const latest = findCall(fresh.rows, { sessionID, tool: record.tool, callID: record.callID });
          if (messages[index]?.parts?.[p] !== part || !part.state || !latest?.part.state ||
            latest.part.state.status !== "completed" || !matches(record, latest.message, latest.part) ||
            !sameResult(record, part) || !sameResult(record, latest.part)) continue;
          const parts = [...(messages[index].parts ?? [])];
          const next = { ...part, state: { ...part.state, output: record.original ? part.state.output : record.modelText } };
          parts[p] = next;
          messages[index] = { ...messages[index], parts };
          exempt.add(next);
        }
      });
      const pruned = whole ? 0 : pruneWindow(messages, exempt);
      if (pruned) diagnose(`tool_result_age_pruned:${pruned}`);
    },
    async summaryContext(sessionID: string): Promise<string | undefined> {
      if (!options.summaryMaterials) return;
      let rendered: string | undefined;
      await safe(async () => {
        const started = now(), current = await active(sessionID);
        if (current?.strategy.summaryMaterials !== COMPACTION_MATERIALS_VERSION || current.strategy.mode === "B-N") return;
        if (!permitsReadMaterials(current.config, current.sessionPermission)) { diagnose("tool_result_summary_permission_unsupported"); return; }
        // 不列举整个索引。最多核验最近 32 个 read 候选；按已保存历史顺序，重复路径不回退到旧版本。
        const candidates: Array<{ record: ToolResultRecord; receipt: ReadReceipt }> = [];
        const paths = new Set<string>();
        let examined = 0;
        scan: for (let index = current.rows.length - 1; index >= 0; index--) {
          const message = current.rows[index];
          for (const part of [...(message.parts ?? [])].reverse()) {
            if (part.type !== "tool" || part.tool !== "read") continue;
            if (examined === COMPACTION_MATERIALS_SCAN) break scan;
            examined++;
            const path = part.state?.input?.filePath;
            if (typeof path !== "string" || paths.has(directoryComparisonKey(path))) continue;
            paths.add(directoryComparisonKey(path));
            if (!identity(message, part) || part.state?.status !== "completed") continue;
            const found = findCall(current.rows, { sessionID, tool: "read", callID: part.callID });
            if (found?.part !== part) continue;
            const id = store.resultID({ sessionID, messageID: message.info.id!, partID: part.id!, callID: part.callID! });
            const record = await store.read(sessionID, id).catch(() => { diagnose("tool_result_summary_record_corrupt"); return undefined; });
            const completed = part.state.time?.end, display = part.state.metadata?.display;
            const bounds = z.object({ lineStart: z.number().int().positive(), lineEnd: z.number().int().positive(), truncated: z.boolean() }).safeParse(display);
            if (record?.decision !== "fixed" || record.original !== false || !matches(record, message, part) || !sameResult(record, part) ||
              typeof completed !== "number" || !Number.isFinite(completed) || completed < 0 || completed > started || !bounds.success) continue;
            candidates.push({ record, receipt: { result_id: id, version: record.sourceHash!, path: record.path!, completed_at: completed,
              captured_lines: [bounds.data.lineStart, bounds.data.lineEnd], engine_truncated: bounds.data.truncated } });
          }
        }
        if (!candidates.length) return;
        // 读取期间换账户/撤回/配置变化/来源变化直接降级；不对资料做持久化缓存或事后补写。
        const fresh = await active(sessionID);
        if (!fresh || fresh.account !== current.account || fresh.strategy.summaryMaterials !== current.strategy.summaryMaterials ||
          !permitsReadMaterials(fresh.config, fresh.sessionPermission)) return;
        const receipts = candidates.filter(({ record, receipt }) => {
          const latest = findCall(fresh.rows, { sessionID, tool: record.tool, callID: record.callID });
          const latestRead = fresh.rows.flatMap(row => row.parts ?? []).reverse().find(part => part.type === "tool" && part.tool === "read" &&
            typeof part.state?.input?.filePath === "string" && directoryComparisonKey(part.state.input.filePath) === directoryComparisonKey(receipt.path));
          return latest && latestRead === latest.part && matches(record, latest.message, latest.part) && latest.part.state?.status === "completed" &&
            latest.part.state.time?.end === receipt.completed_at && sameResult(record, latest.part);
        }).map(candidate => candidate.receipt);
        rendered = renderReadMaterials(receipts, { started, finished: now(), examined });
      });
      return rendered;
    },
    tool: {
      description: "按 result_id、version 和 cursor 回读同一会话已保存的 read 输出片段。不会读取当前文件或重执行原工具；仅返回当时捕获范围，原生首次截断内容不可恢复。权限与保留期在每次读取时核验。",
      args: readArgs.shape,
      async execute(input: z.input<typeof readArgs>, context: ReadContext): Promise<string> {
        try {
          const args = readArgs.parse(input), sessionID = context.sessionID;
          if (!sessionID || !context.ask) throw new Error("access_denied");
          const load = async () => {
            const current = await active(sessionID), record = await store.read(sessionID, args.result_id);
            if (!current || !record) throw new Error("missing");
            if (record.decision !== "fixed") throw new Error("capture_failed");
            if (record.sourceHash !== args.version) throw new Error("version_mismatch");
            const found = findCall(current.rows, { sessionID, tool: record.tool, callID: record.callID });
            if (!found || !matches(record, found.message, found.part) || found.part.state?.status !== "completed" ||
              !sameResult(record, found.part) || typeof found.part.state.output !== "string") throw new Error("source_changed");
            return { record, output: found.part.state.output };
          };
          const { record } = await load();
          await context.ask({ permission: "result_read", patterns: [args.result_id], always: [], metadata: {} });
          await context.ask({ permission: "read", patterns: [record.permissionPattern!], always: [], metadata: {} });
          const fresh = await load(); // 审批等待期间注销、撤回、删除和原文变更不能恢复旧内容。
          return JSON.stringify({ result_id: args.result_id, version: args.version, ...readResultPage(fresh.output, args.cursor) });
        } catch (error) {
          const code = error instanceof Error && ["missing", "capture_failed", "version_mismatch", "source_changed", "tool_result_cursor_invalid", "tool_result_access_expired"].includes(error.message)
            ? error.message : "access_denied_or_unavailable";
          diagnose(`tool_result_read:${code}`);
          return JSON.stringify({ error: code });
        }
      },
    },
  };
}
