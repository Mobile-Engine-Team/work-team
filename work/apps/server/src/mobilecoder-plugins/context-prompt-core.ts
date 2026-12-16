import { contextDigest, ContextPromptStore, type ContextSource, type ContextPromptState, type ContextBoundary } from "./context-prompt-store.js";

export type ContextPart = {
  id?: string; messageID?: string; sessionID?: string; type: string; text?: string;
  synthetic?: boolean; ignored?: boolean; metadata?: Record<string, unknown>;
  auto?: boolean; overflow?: boolean; tail_start_id?: string; url?: string; mime?: string; filename?: string;
  tool?: string; state?: { input?: Record<string, unknown>; output?: string };
};
export type ContextInfo = {
  id?: string; sessionID?: string; role: string; agent?: string; system?: string;
  parentID?: string; summary?: unknown; finish?: string; error?: unknown;
  time?: { created?: number; completed?: number };
};
export type ContextMessage = { info?: ContextInfo; parts?: ContextPart[] };
type Session = { id: string; directory: string; parentID?: string; revert?: unknown; metadata?: Record<string, unknown> };
type ReadResult<T> = { data?: T; response?: { headers: { get(name: string): string | null } } };
// 参数形状对齐引擎注入的 client（@mobile-coder/sdk / @opencode-ai/sdk v2）：会话标识是
// 顶层 `sessionID`，signal 走第二个 options 参数。旧式 `{ path: { id }, signal }` 会被
// SDK 忽略、请求路径留下未替换的 `{sessionID}` 并返回 400（2026-11-04 修复）。
type SessionParams = { sessionID: string; directory?: string };
type SessionReadOptions = { signal?: AbortSignal };
export type ContextClient = {
  session: {
    get(params: SessionParams, options?: SessionReadOptions): Promise<ReadResult<Session>>;
    messages(params: SessionParams, options?: SessionReadOptions): Promise<ReadResult<ContextMessage[]>>;
  };
};
export type ReminderPolicy = { fingerprint: string; text: string };
export type ContextPromptOptions = {
  client: ContextClient; store: ContextPromptStore;
  directoryKey: (directory: string) => string;
  skills: boolean; system: boolean;
  diagnostic?: (reason: string) => void;
};

function infoOf(message: ContextMessage) {
  const info = message.info;
  return info?.id && info.sessionID && info.agent ? info : undefined;
}
function systemDigest(info: ContextInfo): string {
  return contextDigest([typeof info.system === "string", info.system ?? null]);
}
export function sourceDigest(message: ContextMessage): string {
  // 不记录正文；忽略引擎保存后填入的时间，保留 parts 的内容、身份及顺序。
  return contextDigest((message.parts ?? []).map(({ id, messageID, sessionID, type, text, synthetic, ignored, metadata, url, mime, filename }) =>
    ({ id, messageID, sessionID, type, text, synthetic, ignored, metadata, url, mime, filename })));
}
function submission(message: ContextMessage): boolean {
  const info = infoOf(message);
  const parts = message.parts;
  return Boolean(info?.role === "user" && !["title", "summary", "compaction"].includes(info.agent ?? "") && parts?.length &&
    parts.every(part => part.id && part.messageID === info.id && part.sessionID === info.sessionID &&
      ["text", "file", "agent"].includes(part.type) && !part.metadata?.compaction_continue) &&
    parts.some(part => !part.ignored && (part.type === "file" || (part.type === "text" && !part.synthetic && Boolean(part.text?.trim())))));
}
function continuation(message: ContextMessage): boolean {
  const info = infoOf(message);
  const parts = message.parts;
  return Boolean(info?.role === "user" && parts?.length === 1 && parts[0].id &&
    parts[0].messageID === info.id && parts[0].sessionID === info.sessionID &&
    parts[0].type === "text" && parts[0].synthetic === true &&
    parts[0].metadata?.compaction_continue === true && !parts[0].ignored);
}
function control(message: ContextMessage): ContextPart | undefined {
  return message.info?.role === "user" && message.parts?.length === 1 && message.parts[0].type === "compaction"
    ? message.parts[0] : undefined;
}
function completedSummary(message: ContextMessage, controlID: string): boolean {
  const info = message.info;
  return Boolean(info?.role === "assistant" && info.agent === "compaction" && info.summary === true &&
    info.parentID === controlID && info.finish === "stop" && info.time?.completed && !info.error);
}
function savedSource(source: ContextSource, messages: ContextMessage[]): ContextMessage | undefined {
  const message = messages.find(item => item.info?.id === source.id);
  if (!message?.info || message.info.agent !== source.agent || sourceDigest(message) !== source.digest ||
    systemDigest(message.info) !== source.systemDigest) return undefined;
  if (source.kind === "submission" ? !submission(message) : !continuation(message)) return undefined;
  return message;
}
function makeSource(message: ContextMessage, kind: ContextSource["kind"]): ContextSource | undefined {
  const info = infoOf(message);
  if (!info?.id || !info.agent) return undefined;
  return { id: info.id, agent: info.agent, kind, digest: sourceDigest(message), systemDigest: systemDigest(info) };
}

/** P1 只支持有精确 chat.message 登记的新主会话及普通自动压缩。
 * 引擎保存记录是权威源；hook 视图只用于投影，不能推动压缩边界或猜测输入来源。
 */
export function createContextPromptController(options: ContextPromptOptions) {
  const { store, client } = options;
  const ownedParts = new WeakSet<ContextPart>();
  const ownedSystems = new WeakMap<ContextInfo, string>();
  let policyEpoch: number | undefined;
  let configuredPolicy: string | undefined;
  const diagnose = (reason: string) => options.diagnostic?.(reason);
  async function readHistory(sessionID: string) {
    const [session, result] = await Promise.all([
      client.session.get({ sessionID }, { signal: AbortSignal.timeout(10_000) }),
      client.session.messages({ sessionID }, { signal: AbortSignal.timeout(10_000) }),
    ]);
    const value = session.data;
    if (!value || value.id !== sessionID || options.directoryKey(value.directory) !== store.scope ||
      value.parentID || value.revert || (value.metadata && Object.keys(value.metadata).length)) throw new Error("context_session_unsupported");
    // 不把分页误当全量；暂不支持有 next 的入口。
    if (!result.data || /rel=["']?next/.test(result.response?.headers.get("link") ?? "")) throw new Error("context_history_incomplete");
    const messages = result.data;
    const ids = messages.map(message => message.info?.id);
    if (ids.some(id => !id) || new Set(ids).size !== ids.length ||
      messages.some(message => message.info?.sessionID !== sessionID)) throw new Error("context_history_identity");
    return messages;
  }
  async function safely(action: () => Promise<void>) {
    try { await action(); } catch (error) {
      diagnose(error instanceof Error ? error.message.split("\n")[0] : "context_unavailable");
    }
  }
  function resolvedSystem(state: ContextPromptState, sourceID: string, messages: ContextMessage[]): ContextInfo | undefined {
    const visited = new Set<string>();
    let id = sourceID;
    while (!visited.has(id)) {
      visited.add(id);
      const source = state.sources.find(item => item.id === id);
      if (!source) return undefined;
      const saved = savedSource(source, messages);
      if (!saved?.info) return undefined;
      if (source.kind === "submission") return saved.info;
      const boundary = state.boundaries.find(item => item.control === source.boundary && item.continuation === id);
      if (!boundary || !validBoundary(boundary, messages) || source.predecessor !== boundary.source ||
        previousUser(state, messages, boundary.control)?.info?.id !== boundary.source) return undefined;
      id = source.predecessor;
    }
    return undefined;
  }
  function validBoundary(boundary: Omit<ContextBoundary, "summary"> & { summary?: string }, messages: ContextMessage[]): boolean {
    const parent = messages.find(item => item.info?.id === boundary.control);
    const summary = messages.find(item => item.info?.id === boundary.summary);
    const part = parent && control(parent);
    const parentIndex = parent ? messages.indexOf(parent) : -1;
    const summaryIndex = summary ? messages.indexOf(summary) : -1;
    return Boolean(part?.auto === (boundary.auto ?? true) && part.overflow !== true && part.tail_start_id === boundary.tail &&
      parent?.info?.agent === boundary.agent && summary && completedSummary(summary, boundary.control) &&
      summaryIndex > parentIndex && !messages.slice(parentIndex + 1, summaryIndex).some(message => message.info?.role === "user") &&
      messages.filter(message => completedSummary(message, boundary.control)).length === 1 &&
      (!boundary.continuation || messages.slice(summaryIndex + 1).find(message => message.info?.role === "user")?.info?.id === boundary.continuation));
  }
  function previousUser(state: ContextPromptState, messages: ContextMessage[], controlID: string): ContextMessage | undefined {
    const index = messages.findIndex(message => message.info?.id === controlID);
    if (index < 0) return undefined;
    for (const message of messages.slice(0, index).reverse()) {
      if (message.info?.role !== "user") continue;
      if (control(message) && state.boundaries.some(boundary => boundary.control === message.info?.id && validBoundary(boundary, messages))) continue;
      return message;
    }
  }
  async function currentPolicy(policy?: ReminderPolicy): Promise<boolean> {
    if (!policy) return false;
    if (configuredPolicy === undefined) return true;
    // S 的目录策略记录不可用时只停止 S，不能顺带阻断已核验的 A。
    const published = await store.policy().catch(() => { diagnose("context_policy_unavailable"); return undefined; });
    return published?.epoch === policyEpoch && published?.fingerprint === policy.fingerprint && configuredPolicy === policy.fingerprint;
  }
  function setPendingAnchor(state: ContextPromptState, id: string, policy: ReminderPolicy | undefined, boundary: string | null,
    reason: "submission" | "policy-change" | "compaction" = "submission") {
    if (!state.skills || !policy) return;
    if (state.anchor?.policy === policy.fingerprint && state.anchor.boundary === boundary && state.anchor.epoch === policyEpoch) return;
    if (state.pendingAnchor?.policy === policy.fingerprint && state.pendingAnchor.boundary === boundary && state.pendingAnchor.epoch === policyEpoch) return;
    state.generation = Math.max(state.generation ?? 0, state.anchor?.generation ?? 0, state.pendingAnchor?.generation ?? 0) + 1;
    state.pendingAnchor = { id, policy: policy.fingerprint, text: policy.text,
      generation: state.generation, boundary, epoch: policyEpoch, reason };
  }

  return {
    async configure(policy?: ReminderPolicy) {
      configuredPolicy = policy?.fingerprint;
      await safely(async () => {
        // 默认关闭且从未启用 S 的目录不创建策略记录。
        if (policy && (options.skills || await store.policy())) policyEpoch = await store.configure(policy.fingerprint);
      });
    },
    async managesSystem(sessionID: string): Promise<boolean> {
      try {
        const state = await store.settled(sessionID);
        return Boolean(state?.system && (state.activated || state.anchor || state.suspended));
      } catch {
        const enrolled = await store.enrollment(sessionID).catch(() => ({ system: true, activated: true }));
        return Boolean(enrolled?.system && enrolled.activated !== false);
      }
    },
    async summarySystem(sessionID: string): Promise<string | undefined> {
      // compacting 只给 sessionID；仅接受唯一尚未完成的控制消息且没有后来的 user。
      // 不用会话最后 system 或全局 phase 为摘要挑选语言。
      try {
        const state = await store.settled(sessionID);
        if (!state?.system || state.suspended) return undefined;
        const history = await readHistory(sessionID);
        const pending = history.filter(message => control(message) &&
          !history.some(summary => completedSummary(summary, message.info?.id ?? "")));
        if (pending.length !== 1) return undefined;
        const parent = pending[0];
        const index = history.indexOf(parent);
        if (history.slice(index + 1).some(message => message.info?.role === "user")) return undefined;
        const previous = previousUser(state, history, parent.info?.id ?? "");
        const source = state.sources.find(source => source.id === previous?.info?.id && source.agent === parent.info?.agent);
        return source ? resolvedSystem(state, source.id, history)?.system : undefined;
      } catch { diagnose("context_summary_source_unavailable"); }
      return undefined;
    },
    async compacting(sessionID: string) {
      await safely(async () => {
        if (!await store.read(sessionID)) return;
        await store.change(sessionID, async state => {
          if (!state || state.suspended) return { value: undefined };
          const messages = await readHistory(sessionID);
          const parentIndex = messages.map(message => message.info?.role).lastIndexOf("user");
          const parent = messages[parentIndex]; const part = parent && control(parent);
          const controlID = parent?.info?.id;
          // 手动压缩没有 autocontinue hook；compacting 在摘要壳创建之前，只登记唯一待处理控制消息。
          if (!controlID || part?.auto !== false || part.overflow === true ||
            state.boundaries.some(boundary => boundary.control >= controlID)) return { value: undefined };
          const unfinished = messages.filter(message => control(message) && !messages.some(summary => completedSummary(summary, message.info?.id ?? "")));
          if (unfinished.length !== 1 || unfinished[0].info?.id !== controlID) return { value: undefined };
          const previous = previousUser(state, messages, controlID);
          const source = state.sources.find(source => source.id === previous?.info?.id && source.agent === parent.info?.agent);
          if (!source || !resolvedSystem(state, source.id, messages)) return { value: undefined };
          state.pendingCompaction = { control: controlID, source: source.id, agent: source.agent, auto: false };
          return { state, value: undefined };
        });
      });
    },
    async submitted(input: { sessionID?: string; agent?: string }, message: ContextMessage, policy?: ReminderPolicy) {
      if (!input.sessionID || input.sessionID !== message.info?.sessionID) return;
      if (!submission(message) || (input.agent !== undefined && input.agent !== message.info?.agent)) {
        const id = message.info?.id;
        const sessionID = input.sessionID;
        if (id) await safely(async () => {
          await store.change(sessionID, async state => {
            if (state && !state.rejected?.includes(id)) (state.rejected ??= []).push(id);
            return { state, value: undefined };
          }, { existingOnly: true });
        });
        return;
      }
      const source = makeSource(message, "submission");
      if (!source || !input.sessionID) return;
      const sessionID = input.sessionID;
      await safely(async () => {
        await store.change(sessionID, async current => {
          if (!current && !options.skills && !options.system) return { value: undefined };
          if (current?.suspended) return { value: undefined };
          const messages = await readHistory(sessionID);
          // 只在首次保存之前入组；旧会话、分叉及来源未知会话不迁移。
          if (!current && messages.length !== 0) return { value: undefined };
          const state: ContextPromptState = current ?? { version: 1, scope: store.scope, sessionID, revision: 0,
            skills: options.skills, system: options.system, suspended: false, sources: [], boundaries: [] };
          if (state.sources[0] && state.sources[0].agent !== source.agent) {
            state.suspended = true;
            return { state, value: undefined };
          }
          const recorded = state.sources.find(item => item.id === source.id);
          if (recorded && recorded.digest !== source.digest) throw new Error("context_candidate_changed");
          if (recorded) return { value: undefined };
          // v1.16.2 的已登记 msg ID 是递增身份；这里只拒绝迟到登记，不用它推导压缩边界。
          if (state.sources.some(item => item.kind === "submission" && item.id > source.id)) return { value: undefined };
          state.sources.push(source);
          setPendingAnchor(state, source.id, await currentPolicy(policy) ? policy : undefined, state.boundaries.at(-1)?.control ?? null);
          return { state, value: undefined };
        }, { existingOnly: !options.skills && !options.system });
      });
    },
    async autocontinue(input: { sessionID: string; agent: string; message: ContextInfo; overflow: boolean }) {
      if (input.overflow || input.message.sessionID !== input.sessionID || input.message.agent !== input.agent) return;
      await safely(async () => {
        if (!await store.read(input.sessionID)) return;
        await store.change(input.sessionID, async state => {
          if (!state || state.suspended) return { value: undefined };
          const messages = await readHistory(input.sessionID);
          const parentIndex = messages.findIndex(item => item.info?.id === input.message.id);
          const parent = messages[parentIndex];
          const part = parent && control(parent);
          if (!parent?.info?.id || part?.auto !== true || part.overflow === true || parent.info.agent !== input.agent) return { value: undefined };
          const controlID = parent.info.id;
          if (state.boundaries.some(boundary => boundary.control >= controlID)) return { value: undefined };
          if (state.pendingCompaction && state.pendingCompaction.control >= controlID) return { value: undefined };
          if (messages.slice(parentIndex + 1).some(item => item.info?.role === "user")) return { value: undefined };
          const summaries = messages.filter(item => completedSummary(item, controlID));
          if (summaries.length !== 1 || !summaries[0].info?.id) return { value: undefined };
          // 只跳过已核验的旧控制消息；未知提交或缺失 system 均不得越过。
          const previous = previousUser(state, messages, controlID);
          const source = state.sources.find(item => item.id === previous?.info?.id);
          if (!source || source.agent !== input.agent || !resolvedSystem(state, source.id, messages)) return { value: undefined };
          // 因果 hook 在生成 continue 前保存，session.compacted 后才绑定生成消息。
          state.pendingCompaction = { control: parent.info.id, summary: summaries[0].info.id,
            source: source.id, agent: input.agent, tail: part.tail_start_id };
          return { state, value: undefined };
        });
      });
    },
    async compacted(sessionID: string, policy?: ReminderPolicy) {
      await safely(async () => {
        await store.change(sessionID, async state => {
          const pending = state?.pendingCompaction;
          if (!state || state.suspended || !pending) return { value: undefined };
          const messages = await readHistory(sessionID);
          // tail_start_id 由成功摘要发布，手动压缩登记时尚不存在；只在这个完成事件核验。
          if (pending.auto === false) {
            const parent = messages.find(message => message.info?.id === pending.control);
            const part = parent && control(parent);
            const summaries = messages.filter(message => completedSummary(message, pending.control));
            if (summaries.length !== 1 || !summaries[0].info?.id) return { value: undefined };
            pending.summary = summaries[0].info.id;
            pending.tail = part?.tail_start_id;
          }
          if (!pending.summary || !validBoundary(pending, messages)) return { value: undefined };
          const summaryIndex = messages.findIndex(item => item.info?.id === pending.summary);
          const nextUsers = messages.slice(summaryIndex + 1).filter(item => item.info?.role === "user");
          // 并发提交、伪造 metadata、多个候选均不推断生成关系。
          if (pending.auto === false ? nextUsers.length !== 0 : nextUsers.length !== 1 || !continuation(nextUsers[0])) return { value: undefined };
          // chat.message 到保存之间可跨越压缩 hook；完成与重放时都重新核对紧邻的逻辑前驱。
          if (previousUser(state, messages, pending.control)?.info?.id !== pending.source ||
            !resolvedSystem(state, pending.source, messages)) return { value: undefined };
          const source = pending.auto === false ? undefined : makeSource(nextUsers[0], "continue");
          if (pending.auto !== false && (!source || source.agent !== pending.agent || state.sources.some(item => item.id === source.id) ||
            state.rejected?.includes(source.id))) return { value: undefined };
          if (source) {
            source.predecessor = pending.source; source.boundary = pending.control;
            pending.continuation = source.id; state.sources.push(source);
          }
          state.boundaries.push({ ...pending, summary: pending.summary }); delete state.pendingCompaction;
          const anchorIndex = messages.findIndex(item => item.info?.id === state.anchor?.id);
          const tailIndex = messages.findIndex(item => item.info?.id === pending.tail);
          const parentIndex = messages.findIndex(item => item.info?.id === pending.control);
          if (state.anchor && tailIndex >= 0 && anchorIndex >= tailIndex && anchorIndex < parentIndex) {
            state.anchor.boundary = pending.control;
          } else if (source) {
            // 已发布提醒退出有效尾部，只能由本次已证明的 continue 接替。
            setPendingAnchor(state, source.id, await currentPolicy(policy) ? policy : undefined, pending.control, "compaction");
          } else {
            delete state.pendingAnchor; // 等下一次已登记提交，不把手动控制消息作为提醒承载点。
          }
          return { state, value: undefined };
        }, { existingOnly: true });
      });
    },
    async removed(sessionID: string) {
      await safely(async () => { await store.remove(sessionID); });
    },
    async suspended(sessionID: string) {
      await safely(async () => {
        await store.change(sessionID, async state => {
          if (state) state.suspended = true;
          return { state, value: undefined };
        }, { existingOnly: true });
      });
    },
    async project(messages: ContextMessage[], policy?: ReminderPolicy): Promise<boolean> {
      const sessionIDs = new Set(messages.map(item => item.info?.sessionID).filter(id => id !== undefined));
      if (sessionIDs.size !== 1) return sessionIDs.size > 1;
      const sessionID = [...sessionIDs][0];
      // 清理只针对本实例实际投影的 part，不按标签删除用户或其它插件的内容。
      for (const [index, message] of messages.entries()) {
        if (message.parts?.some(part => ownedParts.has(part))) messages[index] = { ...message, parts: message.parts.filter(part => !ownedParts.has(part)) };
        if (message.info && ownedSystems.has(message.info)) {
          if (message.info.system === ownedSystems.get(message.info)) delete message.info.system;
          ownedSystems.delete(message.info);
        }
      }
      let enrolled = false;
      try {
        let state = await store.settled(sessionID);
        if (!state) return false;
        enrolled = state.skills;
        if (state.suspended) return enrolled;
        const history = await readHistory(sessionID);
        if (!state.activated && !state.anchor) {
          // 保存失败/入口归一化使首个候选无法核验：尚未发布固定投影，维持 C0。
          const first = state.sources[0];
          if (!first || !savedSource(first, history)) return false;
          const revision = state.revision;
          state = await store.change(sessionID, async current => {
            if (!current || current.revision !== revision) return { value: current };
            current.activated = true;
            return { state: current, value: current };
          });
        }
        if (!state) return false;
        const policyCurrent = await currentPolicy(policy);
        const selected = state.pendingAnchor ?? state.anchor;
        if (state.skills && policyCurrent && (selected?.policy !== policy?.fingerprint || selected?.epoch !== policyEpoch)) {
          // 配置变化是登记事件；承载点来自已登记来源，不从本次摘要/分页视图选点。
          const latest = state.sources.at(-1);
          const lastUser = [...history].reverse().find(message => message.info?.role === "user");
          if (latest && lastUser?.info?.id === latest.id && savedSource(latest, history) && resolvedSystem(state, latest.id, history)) {
            const revision = state.revision;
            state = await store.change(sessionID, async current => {
              if (!current || current.revision !== revision || !await currentPolicy(policy)) return { value: current };
              setPendingAnchor(current, latest.id, policy, current.boundaries.at(-1)?.control ?? null, "policy-change");
              return { state: current, value: current };
            });
          }
        }
        if (!state) return enrolled;
        const pending = state.pendingAnchor;
        if (policyCurrent && pending && pending.epoch === policyEpoch && pending.policy === policy?.fingerprint && pending.text === policy?.text && messages.some(item => item.info?.id === pending.id)) {
          const revision = state.revision;
          const source = state.sources.find(item => item.id === pending.id);
          if (source && savedSource(source, history) &&
            (source.kind !== "continue" || resolvedSystem(state, source.id, history))) {
            state = await store.change(sessionID, async current => {
              if (!current || current.revision !== revision || !await currentPolicy(policy)) return { value: current };
              current.anchor = pending; delete current.pendingAnchor;
              return { state: current, value: current };
            });
          }
        }
        if (!state || state.suspended) return enrolled;
        if ((await store.read(sessionID))?.revision !== state.revision) {
          diagnose("context_stale_projection");
          return enrolled;
        }
        // A 必须保留主循环持有的 info 引用；不调用引擎 updateMessage。
        if (state.system) for (const message of messages) {
          const info = message.info;
          if (!info || info.role !== "user" || info.system !== undefined) continue;
          const source = state.sources.find(item => item.id === info.id && item.kind === "continue");
          if (!source || source.agent !== info.agent || sourceDigest(message) !== source.digest) continue;
          const original = resolvedSystem(state, source.id, history);
          if (typeof original?.system === "string") {
            info.system = original.system;
            ownedSystems.set(info, original.system);
          }
        }
        const anchor = state.anchor;
        if (!state.skills || !policyCurrent || !anchor || anchor.epoch !== policyEpoch || anchor.policy !== policy?.fingerprint || anchor.text !== policy?.text ||
          !await currentPolicy(policy)) return enrolled;
        const source = state.sources.find(item => item.id === anchor.id);
        const boundary = state.boundaries.at(-1);
        if (!source || !savedSource(source, history) ||
          (source.kind === "continue" && !resolvedSystem(state, source.id, history)) || (boundary &&
          (anchor.boundary !== boundary.control || !validBoundary(boundary, history)))) return enrolled;
        // 新边界未核验/旧分页缺失均不选新点；当前视图含旧锚点时才重放。
        const index = messages.findIndex(item => item.info?.id === anchor.id && item.info.agent === source.agent);
        if (index < 0) return enrolled;
        const message = messages[index];
        // 执行中补充可能被引擎包裹；身份来自登记，投影保留该视图全部原 parts。
        const part: ContextPart = { type: "text", synthetic: true, text: anchor.text };
        ownedParts.add(part);
        messages[index] = { ...message, parts: [...(message.parts ?? []), part] };
        return enrolled;
      } catch (error) {
        diagnose(error instanceof Error ? error.message.split("\n")[0] : "context_unavailable");
        // 记录损坏/存储故障时不能假定尚未启用并重新搬移提醒。
        const marker = await store.enrollment(sessionID).catch(() => ({ skills: true, activated: true }));
        return Boolean(marker?.skills && marker.activated !== false);
      }
    },
  };
}
