/**
 * Expert → task hand-off. An expert IS an engine agent; a team is a lead agent
 * (主智能体) plus sub-agents. When the user clicks 召唤, we stash the chosen
 * preset so the session route can, on the next send: install the package into the
 * unified expert store (published to the global agents pool) when not yet
 * installed, and set the composer's selectedAgent to that agent (for a team: its
 * lead agent). Engine pickup happens via the summon/prepare prompt-gate reload,
 * not the send path. Persisted to localStorage so navigation to /session
 * survives a route remount.
 */

import { accountStorageKey, subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { unbindExpertSession } from "../auth/mobilework-client";
import type { ExpertPackageSource } from "../auth/mobilework-client";
import { clearPendingExpertManagerDraft } from "./expert-manager-handoff";
import { removeSessionExpertBinding, setSessionExpertBinding } from "./expert-manager-session";
import {
  DRAFT_SEEDANCE_PANEL_SCOPE,
  clearSeedanceMode,
  clearSeedancePanelParams,
} from "../session/seedance/seedance-mode-store";

/** 召唤来源类型的权威定义在 mobilework-client（`ExpertPackageSource`），此处仅 re-export。 */
export type { ExpertPackageSource };

export type ExpertSelectionScope =
  | { kind: "draft" }
  | { kind: "session"; workspaceId: string; sessionId: string };

export type PendingExpert = {
  /** Distinguishes repeated summons of the same package while preparation is in flight. */
  selectionId?: string;
  /** Legacy pending records belong to the new-task draft. */
  scope?: ExpertSelectionScope;
  /**
   * 召唤对象类型：expert=单专家，team=专家团，staff=数智员工（本地组装后的主 agent）。
   * staff 复用同一套 pending/lead 交接机制，但 packageSource 为 "digital-employee"，
   * 且 `packageInstalled` 恒为 true（组装在召唤前已完成），发送时走纯选择。
   */
  kind: "expert" | "team" | "staff";
  id: string;
  name: string;
  /** Preset expert/team avatar data URL or asset URL for UI display. */
  avatarSrc?: string;
  /** Example prompt to prefill the new task composer after summon. */
  prompt?: string;
  /** 能力介绍：最近召唤浮层 hover 展示；缺省时回退 prompt。 */
  description?: string;
  /** Engine agent id to switch execution to (for a team: the lead agent). */
  agentId: string;
  /** Package source for expertSlug/teamSlug installs. Defaults to bundled presets. */
  packageSource?: ExpertPackageSource;
  /** Source package revision captured by the trusted desktop manifest reader. */
  packageRevision?: string;
  /** 资产平台 assetId；目录召唤走 install-package 下载安装时写入。内置 preset
   * 召唤时由渲染层按环境映射（asset-mapping.<env>.json）解析填入（PRD §3.2）。 */
  assetId?: string;
  /** 内置包 manifest 静态版本（PRD §3.1）：召唤时透传；record.version > 它时
   * prepareDraftExpert 走状态 C 路由复用已装云包（PRD §6.3）。 */
  version?: string;
  /**
   * 资产安装包已在进入会话前安装完成（含 prompt 门禁 reload）；
   * preparePendingExpertForSend 退化为纯选择，不再刷新引擎。
   */
  packageInstalled?: boolean;
  /** Single-expert package slug. When set, the whole expert package
   * (agent + skills + opencode.json) is installed into the workspace. */
  expertSlug?: string;
  /** Team package slug. When set, the whole team (agents + skills +
   * opencode.json) is installed into the workspace instead of writing a single
   * agent; `agentId` is the team's primary (lead) agent. */
  teamSlug?: string;
  /** 专家团静态成员（子专家）agent id 清单；召唤注册时随 kind="group" 上报为 expertGroupList.expertIds。 */
  memberIds?: string[];
  /** Connector ids (mcp-presets.json) this team needs; auto-connected on summon. */
  requiredConnectors?: string[];
  /** MobileWork: when set, this preset is NOT an opencode agent — it routes the
   * session's sends to an external flow. "seedance" = the A2A video generator. */
  videoMode?: "seedance";
  /** Default generation params for a videoMode preset (画幅/时长/风格/分辨率). */
  seedanceParams?: { ratio: string; duration: number; style: string; resolution: string };
};

/**
 * expert-meta 上报登记的身份 id：资产专家用资产平台 assetId；预置包没有资产
 * 身份，回退包 slug（团队 teamSlug / 单专家 expertSlug）。数智员工没有包 slug，
 * 优先用云端 assetId（云端 agentId），缺失时回退引擎 agent 标识（召唤时传入的
 * agentSlug = agentId）。返回 undefined 表示无可登记身份（如 seedance 外部流程），
 * 调用方跳过登记——与资产专家行为一致，上报侧（reporting 插件）再回退裸 agent id。
 * 按 kind 分支取 slug：team 只认 teamSlug、expert 只认 expertSlug，残留
 * 对象同时带两 slug 时也不会误取另一侧。slug 与资产 UUID 非同构（平台按资
 * 产中心校验则判非法），能否作 id 需平台书面确认；确认前保持现状并在此注释
 * 标记，不改口径。
 */
export function reportAssetIdForPending(
  pending: Pick<PendingExpert, "assetId" | "kind" | "teamSlug" | "expertSlug" | "agentId">,
): string | undefined {
  if (pending.assetId) return pending.assetId;
  if (pending.kind === "team") return pending.teamSlug;
  // 数智员工没有包 slug；无云端 assetId 时回退引擎 agent 标识（= agentSlug）。
  if (pending.kind === "staff") return pending.agentId || undefined;
  return pending.expertSlug;
}

/**
 * expert-meta 上报的 agentType（接口 §3.6）：数智员工（kind="staff"）恒为 2，
 * 其余专家/专家团为 1。与 {@link reportAssetIdForPending} 并列——身份 id 与
 * 类型分开，各自单一来源。调用方登记时数智员工不受「有无资产 id」门控，恒登记。
 */
export function reportAgentTypeForPending(
  pending: Pick<PendingExpert, "kind">,
): 1 | 2 {
  return pending.kind === "staff" ? 2 : 1;
}

const KEY = "mobilework.pendingExpert";

/** Dispatched when pending expert preset is set (`detail: PendingExpert`) or cleared (`detail: null`). */
export const EXPERT_SELECTED_EVENT = "mobilework:expert-selected";

/**
 * New-task composer text derived from a pending expert summon.
 * Empty when the pending has no prompt. Callers apply it through
 * shouldApplyExpertPrefillToDraft + markExpertPrefillApplied so a later summon
 * can overwrite the previous prefill residue without clobbering user-typed text.
 */
export function composerDraftTextForPendingExpert(prompt: string | undefined): string {
  return prompt?.trim() ?? "";
}

// ---- 专家预填记账 -----------------------------------------------------------
// eager 预填（session-route.attemptEagerPrepare）把召唤专家的提示语写进新建任务
// 草稿时，用 markExpertPrefillApplied 记录写入的确切文案。之后再次召唤时据此区分
// 草稿内容来源：仍等于记录值 = 上次预填的残留（用户没动过），允许用本次提示语覆盖
// （含空串）；不等于 = 用户手输/改过的内容，必须保留。
// 用内存记录即可：composer 草稿（useComposerStateStore）同为内存态，二者生命周期一致。
// 见 docs/fix-records/2026-09-02-expert-config-clears-typed-draft.md。
let lastAppliedExpertPrefillText: string | null = null;

export function readAppliedExpertPrefillText(): string | null {
  return lastAppliedExpertPrefillText;
}

export function markExpertPrefillApplied(text: string): void {
  lastAppliedExpertPrefillText = text;
}

/**
 * 是否允许用专家提示语覆盖当前新建任务草稿：
 * - 草稿为空（或纯空白）→ 可预填；
 * - 草稿仍等于上次预填文案 → 可覆盖（二次召唤清残留）；
 * - 其余 = 用户手输/改过的内容 → 保留。
 */
export function shouldApplyExpertPrefillToDraft(
  currentDraft: string,
  lastAppliedPrefill: string | null,
): boolean {
  if (currentDraft.trim().length === 0) return true;
  return lastAppliedPrefill !== null && currentDraft === lastAppliedPrefill;
}

export function setPendingExpertPreset(preset: PendingExpert, lead?: ActiveLeadAgent): void {
  try {
    clearPendingExpertManagerDraft();
  } catch {
    /* ignore */
  }
  // 大团标（如商品推荐）data URL 可能 QuotaExceeded；落盘失败不得阻断 lead/事件，否则工具栏不选中。
  try {
    localStorage.setItem(accountStorageKey(KEY), JSON.stringify(preset));
  } catch {
    try {
      const { avatarSrc: _omit, ...rest } = preset;
      localStorage.setItem(accountStorageKey(KEY), JSON.stringify(rest));
    } catch {
      /* ignore */
    }
  }
  if (lead) setActiveLeadAgent(lead);
  // 专家与数智员工共用同一份「最近召唤」记录：合并入口后浮层不再区分来源。
  try {
    pushRecentExpert(preset);
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new CustomEvent(EXPERT_SELECTED_EVENT, { detail: preset }));
  } catch {
    /* ignore */
  }
}

/** Shared by the workspace, personal experts, homepage cards and composer picker. */
export function selectExpertPreset(
  preset: PendingExpert,
  scope: ExpertSelectionScope = { kind: "draft" },
): PendingExpert {
  const pending = { ...preset, selectionId: crypto.randomUUID(), scope };
  setPendingExpertPreset(pending, activeLeadForPendingExpert(pending));
  return pending;
}

export function activeLeadForPendingExpert(pending: PendingExpert): ActiveLeadAgent {
  return {
    agentId: pending.agentId,
    name: pending.name,
    kind: pending.kind,
    avatarSrc: pending.avatarSrc,
    packageSource: pending.packageSource,
    // team/expert 取各自包 slug；数智员工没有包 slug（身份走 assetId），不写 slug。
    slug: pending.kind === "team"
      ? pending.teamSlug
      : pending.kind === "staff"
        ? undefined
        : pending.expertSlug,
    revision: pending.packageRevision,
    primaryAgentId: pending.agentId,
    assetId: pending.assetId,
    version: pending.version,
    scope: pending.scope ?? { kind: "draft" },
  };
}

// ---- 最近召唤专家 (recent experts) --------------------------------------
// A localStorage-backed MRU list of the full PendingExpert presets the user has
// summoned. We keep the whole preset (not just name/id) so re-summoning from the
// composer picker can re-install the package on the next send, exactly like the
// original 召唤 did. Most-recent first, de-duplicated by preset id, capped.

const RECENT_KEY = "mobilework.recentExperts";
export const RECENT_EXPERTS_EVENT = "mobilework:recent-experts";
const RECENT_EXPERTS_MAX = 8;

/** MRU 条目在可用性台账里的候选标识（同一项可能以 catalogId / slug / agentId / assetId 出现）。
 * 与 catalog 台账侧 expertCatalogIdentityKeys 对称：市场召唤的资产条目 id/expertSlug
 * 是平台资产号、agentId 是运行时主 agent，漏掉 assetId 会被可用性过滤误剔除。 */
export function recentExpertIdentityKeys(entry: PendingExpert): string[] {
  const keys = [entry.id, entry.agentId, entry.expertSlug, entry.teamSlug, entry.assetId];
  const seen = new Set<string>();
  for (const key of keys) {
    const trimmed = key?.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

export type RecentExpertAvailability = {
  /** 本机已安装的标识集合（本地专家索引 + 我的专家）。`undefined` = 未知（读不到/离线）。 */
  installed?: ReadonlySet<string> | undefined;
  /** 在架资产目录的标识集合。`undefined` = 未知（目录拉取失败/离线）。 */
  catalog?: ReadonlySet<string> | undefined;
};

/**
 * 「最近召唤」的可用性过滤 —— 唯一的判据（所有消费方都调它，不要各自过滤）。
 *
 * 口径（用户确认）：**本机卸载也保留**——卸载后若仍在架，点它=先装包再召唤，与目录卡片同一链路。
 * 因此只有「既未安装、也不在架」才从列表里消失：
 * - 任一来源未知（离线、目录拉取失败）→ **保留**（fail-open）：判定不了就不删，绝不让「最近召唤」
 *   在弱网下整体消失；
 * - 两个来源都已知且都不命中 → 剔除（真正不可召唤：云端下架 + 本机未装）。
 */
export function filterAvailableRecentExperts(
  entries: readonly PendingExpert[],
  availability: RecentExpertAvailability,
): PendingExpert[] {
  const { installed, catalog } = availability;
  if (installed === undefined || catalog === undefined) return [...entries];
  return entries.filter((entry) => {
    const keys = recentExpertIdentityKeys(entry);
    if (keys.length === 0) return true;
    return keys.some((key) => installed.has(key) || catalog.has(key));
  });
}

export function getRecentExperts(): PendingExpert[] {
  try {
    const raw = localStorage.getItem(accountStorageKey(RECENT_KEY));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PendingExpert =>
        Boolean(entry) &&
        typeof entry === "object" &&
        typeof Reflect.get(entry, "id") === "string" &&
        typeof Reflect.get(entry, "name") === "string" &&
        typeof Reflect.get(entry, "agentId") === "string",
    );
  } catch {
    return [];
  }
}

/**
 * 两条「最近召唤」是否同一专家。同一专家会从多个入口写入，各入口的 id 口径不同：
 * - 内置专家（首页胶囊 / 市场）：id = 包 slug
 * - 我的专家「立即使用」：id = 包 slug，且不带 assetId
 * - 会话浮层「个人专家」：id = `<kind>:<slug>`
 * - 专家市场：id = `presetSourceId ?? assetId`（可能不是 slug），并带 assetId
 */
/** 两条最近召唤是否同一专家（自动化独立 MRU 与会话 MRU 共用判同口径）。 */
export function isSameRecentExpert(a: PendingExpert, b: PendingExpert): boolean {
  // 场景一：同一入口重复召唤，id 未变，直接判同。
  if (a.id === b.id) return true;
  // 场景二：市场与目录都带 assetId（同一资产），id 口径不同但资产号一致。
  if (a.assetId && a.assetId === b.assetId) return true;
  // 场景三：各入口 id/assetId 都对不上
  // 比如：自建专家上架后，
  //    「我的专家」召唤写 id = 包 slug 且不带 assetId，
  //    「专家市场」召唤写 id = 资产号并带 assetId
  if (a.kind === b.kind && a.agentId && a.agentId === b.agentId) return true;
  // 场景四：按包 slug 兜底，同 kind 且 slug 相同
  const getSlug = (preset: PendingExpert) =>
    preset.kind === "team" ? preset.teamSlug : preset.expertSlug;
  const slugA = getSlug(a);
  const slugB = getSlug(b);
  return a.kind === b.kind && Boolean(slugA) && slugA === slugB;
}

export function pushRecentExpert(preset: PendingExpert): void {
  try {
    // MRU 不落盘 data URL，避免多团标叠加配额失败（商品推荐/财经等后写不进）。
    const strip = (entry: PendingExpert): PendingExpert => {
      if (!entry.avatarSrc) return entry;
      const { avatarSrc: _omit, ...rest } = entry;
      return rest;
    };
    const next = [preset, ...getRecentExperts().filter((entry) => !isSameRecentExpert(entry, preset))]
      .slice(0, RECENT_EXPERTS_MAX)
      .map(strip);
    localStorage.setItem(accountStorageKey(RECENT_KEY), JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(RECENT_EXPERTS_EVENT, { detail: next }));
  } catch {
    /* ignore */
  }
}

/** 从「最近召唤专家」剔除匹配条目（如卸载后）：写回并广播，面板随之刷新。 */
export function removeRecentExperts(match: (entry: PendingExpert) => boolean): void {
  try {
    const next = getRecentExperts().filter((entry) => !match(entry));
    localStorage.setItem(accountStorageKey(RECENT_KEY), JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(RECENT_EXPERTS_EVENT, { detail: next }));
  } catch {
    /* ignore */
  }
}

/**
 * 专家不再可召唤后（catalog 卸载 / personal 包永久删除）清理其在 UI 的全部残留
 * 选中态：草稿 lead、各会话 lead（含绑定与视频模式的联动清理，复用
 * clearActiveLeadAgent）、以及未发送的 pending 召唤。不清的话，已失效的专家仍
 * 出现在「最近召唤」/选中 chip 上，选中后发送必然撞「尚未在当前工作空间就绪」；
 * 会话 lead 同样要清——`session-route.tsx` 的 `selectedSessionAgent` 会回退到它，
 * 留着只是把翻车点从「新任务首发」推迟到「旧会话续聊」。
 */
export function clearExpertSelectionEverywhere(args: {
  slug: string;
  catalogId: string;
  primaryAgentId: string;
  /**
   * 限定只清理该来源的引用。personal 包永久删除传 "my-experts"，避免误伤 slug
   * 撞名的预置条目；catalog 卸载不传，按 slug/catalogId/primaryAgentId 全量匹配。
   */
  packageSource?: ExpertPackageSource;
}): void {
  const slug = args.slug.trim();
  if (!slug) return;
  const sameSource = (candidate: { packageSource?: ExpertPackageSource }) =>
    !args.packageSource || candidate.packageSource === args.packageSource;
  const matches = (
    candidate: {
      slug?: string;
      agentId?: string;
      primaryAgentId?: string;
      packageSource?: ExpertPackageSource;
    },
  ) =>
    sameSource(candidate) &&
    (candidate.slug === slug ||
      candidate.agentId === args.primaryAgentId ||
      candidate.primaryAgentId === args.primaryAgentId);

  // 「最近召唤」**不在这里清理**：本机卸载后该项仍可召唤（目录在架时点它=先装包再召唤），
  // 保留它才是「最近用过且现在仍能召唤」的语义。真正从列表里去掉交给读取侧的可用性过滤
  // （既未安装、也不在架时才消失；离线判定不了就保留，见 filterAvailableRecentExperts）。

  const draft = getActiveLeadAgent();
  if (draft && matches(draft)) clearActiveLeadAgent();
  try {
    for (const lead of readSessionLeads().values()) {
      if (lead.scope.kind !== "session" || !matches(lead)) continue;
      clearActiveLeadAgent(lead.scope.workspaceId, lead.scope.sessionId);
    }
  } catch {
    /* ignore UI metadata storage failures */
  }

  try {
    const raw = localStorage.getItem(accountStorageKey(KEY));
    const pending: PendingExpert | null = raw ? JSON.parse(raw) : null;
    if (
      pending &&
      (matches(pending) ||
        (sameSource(pending) &&
          (pending.id === args.catalogId ||
            pending.expertSlug === slug ||
            pending.teamSlug === slug)))
    ) {
      localStorage.removeItem(accountStorageKey(KEY));
      window.dispatchEvent(new CustomEvent(EXPERT_SELECTED_EVENT, { detail: null }));
    }
  } catch {
    /* ignore */
  }
}

function matchesPendingScope(pending: PendingExpert, scope: ExpertSelectionScope): boolean {
  if (scope.kind === "draft") return pending.scope?.kind !== "session";
  return pending.scope?.kind === "session"
    && pending.scope.workspaceId === scope.workspaceId
    && pending.scope.sessionId === scope.sessionId;
}

export function consumePendingExpertPreset(scope?: ExpertSelectionScope): PendingExpert | null {
  try {
    const raw = localStorage.getItem(accountStorageKey(KEY));
    if (!raw) return null;
    const pending: PendingExpert = JSON.parse(raw);
    if (scope && !matchesPendingScope(pending, scope)) return null;
    localStorage.removeItem(accountStorageKey(KEY));
    // Notify listeners (e.g. the composer banner) that the preset is consumed.
    window.dispatchEvent(new CustomEvent(EXPERT_SELECTED_EVENT, { detail: null }));
    return pending;
  } catch {
    return null;
  }
}

export function peekPendingExpertPreset(scope?: ExpertSelectionScope): PendingExpert | null {
  try {
    const raw = localStorage.getItem(accountStorageKey(KEY));
    const pending: PendingExpert | null = raw ? JSON.parse(raw) : null;
    return pending && (!scope || matchesPendingScope(pending, scope)) ? pending : null;
  } catch {
    return null;
  }
}

/**
 * The currently-active lead agent (主智能体) — the expert/team the user summoned,
 * kept so the composer can show its name as long as it stays selected (unlike
 * the one-shot pending preset, which is consumed on first send). Keyed by engine
 * agent id so the composer can match it against `selectedAgent`.
 */
export type ActiveLeadAgent = {
  agentId: string;
  name: string;
  kind: "expert" | "team" | "staff";
  /** Preset expert/team avatar data URL or asset URL for UI display. */
  avatarSrc?: string;
  packageSource?: ExpertPackageSource;
  slug?: string;
  revision?: string;
  primaryAgentId?: string;
  /** 内置 preset 动态更新身份（PRD §3.1/§3.2）：eager 预置消费 pending 后，
   * 发送时的版本检查（collectPresetUpdateAssets）从这里取 assetId/manifest 版本。
   * 仅内置 preset 召唤点（首页卡片/最近召唤）写入；云目录与我的专家不写。 */
  assetId?: string;
  /** 内置包 manifest 静态版本（与 PendingExpert.version 同源）。 */
  version?: string;
  /** The draft owns a summoned expert until the first send creates a session. */
  scope: ExpertSelectionScope;
};

const LEAD_KEY = "mobilework.activeLeadAgent";
const SESSION_LEADS_KEY = "mobilework.sessionActiveLeadAgents.v2";
export const ACTIVE_LEAD_AGENT_EVENT = "mobilework:active-lead-agent";

type DraftActiveLeadAgent = Omit<ActiveLeadAgent, "scope">;

type ParsedActiveLeadAgent = Omit<ActiveLeadAgent, "scope"> & {
  scope: { kind: "draft" } | { kind: "session"; workspaceId?: string; sessionId: string };
};

function sessionLeadKey(workspaceId: string, sessionId: string): string {
  return `${encodeURIComponent(workspaceId)}::${encodeURIComponent(sessionId)}`;
}

function parseActiveLeadAgent(raw: string): ParsedActiveLeadAgent | null {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") return null;

  const agentId = Reflect.get(parsed, "agentId");
  const name = Reflect.get(parsed, "name");
  const kind = Reflect.get(parsed, "kind");
  const avatarSrc = Reflect.get(parsed, "avatarSrc");
  const packageSource = Reflect.get(parsed, "packageSource");
  const slug = Reflect.get(parsed, "slug");
  const revision = Reflect.get(parsed, "revision");
  const primaryAgentId = Reflect.get(parsed, "primaryAgentId");
  const assetId = Reflect.get(parsed, "assetId");
  const version = Reflect.get(parsed, "version");
  const rawScope = Reflect.get(parsed, "scope");
  if (
    typeof agentId !== "string" ||
    typeof name !== "string" ||
    (kind !== "expert" && kind !== "team" && kind !== "staff") ||
    (avatarSrc !== undefined && typeof avatarSrc !== "string") ||
    (packageSource !== undefined
      && packageSource !== "preset"
      && packageSource !== "my-experts"
      && packageSource !== "digital-employee") ||
    (slug !== undefined && typeof slug !== "string") ||
    (revision !== undefined && typeof revision !== "string") ||
    (primaryAgentId !== undefined && typeof primaryAgentId !== "string") ||
    (assetId !== undefined && typeof assetId !== "string") ||
    (version !== undefined && typeof version !== "string")
  ) {
    return null;
  }

  let scope: ParsedActiveLeadAgent["scope"] = { kind: "draft" };
  if (rawScope && typeof rawScope === "object") {
    const scopeKind = Reflect.get(rawScope, "kind");
    if (scopeKind === "session") {
      const sessionId = Reflect.get(rawScope, "sessionId");
      const workspaceId = Reflect.get(rawScope, "workspaceId");
      if (typeof sessionId !== "string" || !sessionId.trim()) return null;
      if (workspaceId !== undefined && (typeof workspaceId !== "string" || !workspaceId.trim())) return null;
      scope = {
        kind: "session",
        sessionId: sessionId.trim(),
        ...(typeof workspaceId === "string" ? { workspaceId: workspaceId.trim() } : {}),
      };
    } else if (scopeKind !== "draft") {
      return null;
    }
  }

  return {
    agentId,
    name,
    kind,
    ...(avatarSrc ? { avatarSrc } : {}),
    ...(packageSource ? { packageSource } : {}),
    ...(slug ? { slug } : {}),
    ...(revision ? { revision } : {}),
    ...(primaryAgentId ? { primaryAgentId } : {}),
    ...(assetId ? { assetId } : {}),
    ...(version ? { version } : {}),
    scope,
  };
}

function readSessionLeads(): Map<string, ActiveLeadAgent> {
  const leads = new Map<string, ActiveLeadAgent>();
  try {
    const raw = localStorage.getItem(accountStorageKey(SESSION_LEADS_KEY));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return leads;
    for (const value of Object.values(parsed)) {
      const lead = parseActiveLeadAgent(JSON.stringify(value));
      if (lead?.scope.kind !== "session" || !lead.scope.workspaceId) continue;
      const normalized: ActiveLeadAgent = {
        ...lead,
        scope: { kind: "session", workspaceId: lead.scope.workspaceId, sessionId: lead.scope.sessionId },
      };
      leads.set(sessionLeadKey(lead.scope.workspaceId, lead.scope.sessionId), normalized);
    }
  } catch {
    // Damaged UI metadata does not affect the source package or execution.
  }
  return leads;
}

function writeSessionLeads(leads: Map<string, ActiveLeadAgent>): void {
  localStorage.setItem(accountStorageKey(SESSION_LEADS_KEY), JSON.stringify(Object.fromEntries(leads)));
}

export function setActiveLeadAgent(lead: ActiveLeadAgent): void {
  try {
    if (lead.scope.kind === "draft") {
      try {
        localStorage.setItem(accountStorageKey(LEAD_KEY), JSON.stringify(lead));
      } catch {
        const { avatarSrc: _omit, ...rest } = lead;
        localStorage.setItem(accountStorageKey(LEAD_KEY), JSON.stringify(rest));
      }
    } else {
      const leads = readSessionLeads();
      leads.set(sessionLeadKey(lead.scope.workspaceId, lead.scope.sessionId), lead);
      try {
        writeSessionLeads(leads);
      } catch {
        leads.set(sessionLeadKey(lead.scope.workspaceId, lead.scope.sessionId), (() => {
          const { avatarSrc: _omit, ...rest } = lead;
          return rest;
        })());
        writeSessionLeads(leads);
      }
    }
  } catch {
    /* ignore UI metadata storage — still notify below */
  }
  try {
    window.dispatchEvent(new CustomEvent(ACTIVE_LEAD_AGENT_EVENT, { detail: lead }));
  } catch {
    /* ignore */
  }
}

export function setDraftActiveLeadAgent(lead: DraftActiveLeadAgent): void {
  setActiveLeadAgent({ ...lead, scope: { kind: "draft" } });
}

export function getActiveLeadAgent(): ActiveLeadAgent | null {
  try {
    const raw = localStorage.getItem(accountStorageKey(LEAD_KEY));
    const lead = raw ? parseActiveLeadAgent(raw) : null;
    return lead?.scope.kind === "draft" ? { ...lead, scope: { kind: "draft" } } : null;
  } catch {
    return null;
  }
}

export function getDraftActiveLeadAgent(): ActiveLeadAgent | null {
  const lead = getActiveLeadAgent();
  return lead?.scope.kind === "draft" ? lead : null;
}

export function getSessionActiveLeadAgent(workspaceId: string, sessionId: string): ActiveLeadAgent | null {
  const workspace = workspaceId.trim();
  const session = sessionId.trim();
  if (!workspace || !session) return null;
  const exact = readSessionLeads().get(sessionLeadKey(workspace, session));
  if (exact) return exact;

  // One-time migration for the old single-value session record. It had no
  // workspace id, so bind it to the workspace that is currently opening that
  // exact session and immediately remove the ambiguous legacy record.
  try {
    const raw = localStorage.getItem(accountStorageKey(LEAD_KEY));
    const legacy = raw ? parseActiveLeadAgent(raw) : null;
    if (legacy?.scope.kind !== "session" || legacy.scope.sessionId !== session) return null;
    const migrated: ActiveLeadAgent = {
      ...legacy,
      scope: { kind: "session", workspaceId: workspace, sessionId: session },
    };
    localStorage.removeItem(accountStorageKey(LEAD_KEY));
    setActiveLeadAgent(migrated);
    return migrated;
  } catch {
    return null;
  }
}

export function updateSessionActiveLeadAgent(
  workspaceId: string,
  sessionId: string,
  update: { name?: string; revision?: string },
): ActiveLeadAgent | null {
  const current = getSessionActiveLeadAgent(workspaceId, sessionId);
  if (!current) return null;
  const next: ActiveLeadAgent = {
    ...current,
    ...(update.name?.trim() ? { name: update.name.trim() } : {}),
    ...(update.revision?.trim() ? { revision: update.revision.trim() } : {}),
  };
  setActiveLeadAgent(next);
  return next;
}

export function transferDraftActiveLeadAgentToSession(
  workspaceId: string,
  sessionId: string,
  agentId?: string | null,
): ActiveLeadAgent | null {
  const lead = getDraftActiveLeadAgent();
  const targetSessionId = sessionId.trim();
  const targetWorkspaceId = workspaceId.trim();
  if (!lead || !targetWorkspaceId || !targetSessionId) return null;
  const next = {
    ...lead,
    agentId: agentId?.trim() || lead.agentId,
    scope: { kind: "session", workspaceId: targetWorkspaceId, sessionId: targetSessionId },
  } satisfies ActiveLeadAgent;
  try {
    localStorage.removeItem(accountStorageKey(LEAD_KEY));
  } catch {
    // UI metadata persistence must not interrupt the first prompt.
  }
  // 召唤换人：先撤掉主进程侧的旧登记，避免这次召唤的是预置专家（不可修改）时，
  // 引擎侧工具仍拿着上一个「我的专家」的身份。可修改的新绑定由本次发送的
  // ensureSessionExpertRevision 带着已核验 revision 重新登记。
  void unbindExpertSession(targetSessionId).catch(() => undefined);
  setActiveLeadAgent(next);
  // 数智员工（kind=staff）没有可修改的专家源包，不登记 expert-manager 绑定。
  if (
    next.kind !== "staff"
    && (next.packageSource === "preset" || next.packageSource === "my-experts")
    && next.slug
    && next.primaryAgentId
  ) {
    try {
      setSessionExpertBinding({
        workspaceId: targetWorkspaceId,
        sessionId: targetSessionId,
        packageSource: next.packageSource,
        kind: next.kind,
        slug: next.slug,
        primaryAgentId: next.primaryAgentId,
        displayName: next.name,
        revision: next.revision ?? "",
      });
    } catch {
      // The expert remains selected even when local UI metadata cannot persist.
    }
  }
  return next;
}

export function clearActiveLeadAgent(workspaceId?: string | null, sessionId?: string | null): void {
  const workspace = workspaceId?.trim() ?? "";
  const session = sessionId?.trim() ?? "";
  if (workspace && session) {
    try {
      const leads = readSessionLeads();
      leads.delete(sessionLeadKey(workspace, session));
      writeSessionLeads(leads);
    } catch {
      /* ignore UI metadata storage failures */
    }
    try {
      removeSessionExpertBinding(workspace, session);
    } catch {
      /* ignore UI metadata storage failures */
    }
    // 会话已不再绑定可修改专家，主进程登记必须同步失效，否则引擎侧工具会继续
    // 声称还能改一个已经换掉或删掉的包。
    void unbindExpertSession(session).catch(() => undefined);
    // lead 被清除 = 该会话退出 seedance 视频模式（模式/面板参数一并清理，
    // 否则本次运行期内无法回到引擎发送——P1-4）。
    clearSeedanceMode(session);
    clearSeedancePanelParams(session);
  } else {
    try {
      localStorage.removeItem(accountStorageKey(LEAD_KEY));
    } catch {
      /* ignore UI metadata storage failures */
    }
    // 草稿态 lead 清除只清草稿作用域的面板参数，不动各会话的视频模式。
    clearSeedancePanelParams(DRAFT_SEEDANCE_PANEL_SCOPE);
  }
  try {
    window.dispatchEvent(new CustomEvent(ACTIVE_LEAD_AGENT_EVENT, { detail: null }));
  } catch {
    /* ignore */
  }
}

/** Plain system-prompt text (no frontmatter) for a team lead — used when
 * injecting the lead persona into a one-off session via promptAsync `system`. */
export function buildTeamSystemPrompt(args: { name: string; leader: string; members: string[] }): string {
  const subs = args.members.filter((m) => m && m !== args.leader);
  const memberList = subs.length ? subs.map((m) => `- ${m}`).join("\n") : "- （无固定成员，按需派生）";
  return `你是专家团「${args.name}」的主智能体（团长：${args.leader}）。

你的团队成员（子智能体）：
${memberList}

作为主智能体，请这样工作：
1. 先理解任务，拆解为可并行/顺序执行的子任务。
2. 为需要的成员角色调用 \`task\` 工具派生子智能体（传入 description 与 prompt，prompt 开头注明其专业角色），可并行派生。
3. 收集各子智能体产出，交叉校验、整合，最终以专家团名义统一交付。
4. 简单任务可直接完成，无需派生子智能体。`;
}

// 未发送的专家选择随本轮登录撤销；历史会话与最近召唤按账号保留。
subscribeIdentityRevocation((previous) => {
  lastAppliedExpertPrefillText = null;
  try {
    localStorage.removeItem(accountStorageKey(KEY, previous));
    localStorage.removeItem(accountStorageKey(LEAD_KEY, previous));
  } catch { /* 存储不可用时仍已撤销本轮内存。 */ }
});
