/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { createManagerHandoffRequestId, stageManagerComposerHandoff, managerHandoffNavigationState } from "../experts/manager-composer-handoff";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { createOpenworkServerClient } from "@/app/lib/openwork-server";

import {
  CalendarDays,
  ChevronDown,
  LayoutTemplate,
  List,
  Loader2,
  ListChecks,
  MessageSquarePlus,
  Plus,
  Search,
  SquarePen,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import { ModuleCollapsedHeaderActions } from "../../shell/module-layout";
import { useUiStateStore } from "../../shell/ui-state-store";
import emptyIllustration from "../../../assets/automation/scheduled-empty.svg";
import recordEmptyIllustration from "../../../assets/automation/automation-record-empty.svg";
import recordEmptyIllustrationDark from "../../../assets/automation/automation-record-empty-dark.svg";
import { useAccountId } from "../auth/auth-provider";
import {
  deleteAutomationJob,
  deleteAutomationRun,
  deleteAutomationRunsForJob,
  getCalendarEvents,
  listAutomationJobs,
  listAutomationRuns,
  listModels,
  setAutomationEnabled,
  unlinkAutomationJobSession,
  type AutomationJob,
  type AutomationRun,
  type CalendarEvent,
} from "../auth/mobilework-client";
import { validateAutomationTaskCountLimits } from "./task-count-limits";
import { type AutomationTemplate } from "../shared/builtin-presets";
import { workspaceSessionRoute } from "../../shell/workspace-routes";
import { WORKSPACE_SESSIONS_CHANGED_EVENT } from "../session/sync/workspace-sessions-changed";
import { CalendarLegend, MonthCalendar, STATUS_LABELS } from "./month-calendar";
import { CreateAutomationModal } from "./create-automation-modal";
import {
  abandonAutomationExpertPickIfPicking,
  consumeAutomationExpertPickResume,
} from "./automation-expert-pick-handoff";
import {
  automationJobIdsToTurnOffForDelistedModel,
  automationSelectableModelValues,
  automationSelectedModelOffShelf,
} from "./automation-model-availability";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { selectActiveWorkspace } from "@/react-app/kernel/selectors";
import { refreshWorkspaceModels } from "../shared/refresh-workspace-models";
import { workspaceModelsInvalidatedEvent } from "@/app/lib/provider-events";
import { automationRunKey, filterAutomationRuns, isAutomationRunDeletable, RUN_LIST_PAGE_SIZE, shouldAppendRunPage, sortRunsByTsDesc, type AutomationRunStatusFilter } from "./automation-run-listing";
import { RunCheckbox, RunRecordRow, RunRecordsToolbar } from "./automation-run-table";
import { MwConfirmDialog } from "@/react-app/domains/settings/mobilework/components/mw-confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { runJobNow } from "./automation-runner";
import { formatDateTime } from "./automation-format";
import { TaskCard } from "./task-card";
import { TemplateGrid, TemplatePickerDialog } from "./template-grid";
import { filterJobs, type TaskCategory } from "./task-filter";
import { automationJobExpired } from "./automation-expiry";
import { t } from "@/i18n";
import { openIssueFeedbackReport } from "@/react-app/domains/settings/mobilework/components/issue-feedback-host";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type View = "list" | "calendar";
/** 顶部 tab：定时任务 / 运行记录。 */
type Tab = "tasks" | "runs";

// 列表/日历切换入口按 PR #35 review 反馈①隐藏（高保真无日历）；
// CalendarView 等代码保留，改回 true 即可恢复日历入口。
const SHOW_VIEW_SWITCHER = false;

function notifyWorkspaceSessionsChanged(workspaceIds: Iterable<string>): void {
  if (typeof window === "undefined") return;
  for (const workspaceId of new Set(workspaceIds)) {
    if (!workspaceId.trim()) continue;
    window.dispatchEvent(
      new CustomEvent(WORKSPACE_SESSIONS_CHANGED_EVENT, {
        detail: { workspaceId },
      }),
    );
  }
}

/** MasterGo 1084:38955 下拉项：浅色灰字、hover #E5F3FF；深色字走 Gray1，面板 #444548，hover 行 #525256。
 *  `whitespace-nowrap`：122 宽面板里 5 个汉字正好卡在临界值，不禁止换行会被折成两行。 */
const AUTOMATION_ADD_MENU_ITEM_CLASS =
  "h-7 gap-1 whitespace-nowrap rounded-[3px] px-2 py-[3px] text-[14px] leading-[22px] font-normal text-[#383C40] dark:text-[var(--mw-gray-1)] " +
  "focus:!bg-[#E5F3FF] focus:!text-[#1890FF] data-highlighted:!bg-[#E5F3FF] data-highlighted:!text-[#1890FF] " +
  "dark:focus:!bg-[var(--mw-dropdown-row-hover)] dark:data-highlighted:!bg-[var(--mw-dropdown-row-hover)] dark:focus:!text-[var(--mw-brand)] dark:data-highlighted:!text-[var(--mw-brand)] " +
  "not-data-[variant=destructive]:focus:**:!text-[#1890FF] data-highlighted:**:!text-[#1890FF] " +
  "dark:not-data-[variant=destructive]:focus:**:!text-[var(--mw-brand)] dark:data-highlighted:**:!text-[var(--mw-brand)] " +
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-[#383C40] dark:[&_svg]:text-[var(--mw-gray-1)] focus:[&_svg]:!text-[#1890FF] data-highlighted:[&_svg]:!text-[#1890FF]";

export function AutomationPage() {
  const accountId = useAccountId();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedJobId = searchParams.get("job");
  const openFromTask = () => {
    const state = useOpenworkStore.getState();
    const workspace = state.workspaces.find(w => w.isDefault) ?? state.workspaces.find(w => w.id === state.activeWorkspaceId);
    if (!workspace) { toast.error(t("automation.chat.workspace_missing")); return; }
    const handoff = stageManagerComposerHandoff({ requestId: createManagerHandoffRequestId(), workspaceId: workspace.id, action: "create-automation", skillId: null, prompt: t("automation.chat.prefill") });
    navigate(workspaceSessionRoute(workspace.id), { state: managerHandoffNavigationState(handoff) });
  };
  const setHomeSurfaceActive = useUiStateStore((state) => state.setHomeSurfaceActive);
  useEffect(() => {
    setHomeSurfaceActive(true);
    return () => setHomeSurfaceActive(false);
  }, [setHomeSurfaceActive]);
  const [view, setView] = useState<View>("list");
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [availableModels, setAvailableModels] = useState<string[] | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [scheduleNow, setScheduleNow] = useState(Date.now);
  const [createOpen, setCreateOpen] = useState(false);
  const [templatePrefill, setTemplatePrefill] = useState<Partial<AutomationJob> | null>(null);
  const [failureRun, setFailureRun] = useState<AutomationRun | null>(null);
  const [pendingDeleteJob, setPendingDeleteJob] = useState<AutomationJob | null>(null);
  const [pendingDeleteRun, setPendingDeleteRun] = useState<AutomationRun | null>(null);
  // 顶部 tab（定时任务 / 运行记录）、分类页签、搜索、批量态都是本页局部状态。
  const [tab, setTab] = useState<Tab>("tasks");
  const [category, setCategory] = useState<TaskCategory>("all");
  const [keyword, setKeyword] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [pendingBatchDelete, setPendingBatchDelete] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  // 运行记录的状态和任务筛选放在页头工具栏，所以状态提到页面这一层。
  const [runStatus, setRunStatus] = useState<AutomationRunStatusFilter>("all");
  const [runJobId, setRunJobId] = useState<string | undefined>(undefined);
  // 运行记录的批量态：页头「批量管理」按钮、每行勾选框、底部固定操作条共用这份状态。
  const [runBatchMode, setRunBatchMode] = useState(false);
  const [selectedRunKeys, setSelectedRunKeys] = useState<string[]>([]);
  const [pendingBatchRunDelete, setPendingBatchRunDelete] = useState(false);

  // 离开运行记录页或改筛选就退出批量态，避免勾选残留、删到看不见的记录。
  useEffect(() => {
    if (tab === "runs") return;
    setRunBatchMode(false);
    setSelectedRunKeys([]);
  }, [tab]);
  useEffect(() => {
    setSelectedRunKeys([]);
  }, [runStatus, runJobId]);

  // 从「召唤个人/其他专家」回跳：恢复草稿并重开弹窗（仅挂载时消费一次）。
  useEffect(() => {
    const resume = consumeAutomationExpertPickResume();
    if (resume) {
      setTemplatePrefill(resume);
      setCreateOpen(true);
      setView("list");
      return;
    }
    abandonAutomationExpertPickIfPicking();
  }, []);

  useEffect(() => {
    if (!requestedJobId) return;
    let cancelled = false;
    void listAutomationJobs(accountId).then(items => {
      if (cancelled) return;
      const job = items.find(item => item.id === requestedJobId);
      if (job) { setTemplatePrefill(job); setCreateOpen(true); setView("list"); }
      else toast.info(t("automation.task_deleted"));
      setSearchParams(params => { params.delete("job"); return params; }, { replace: true });
    }).catch(() => { if (!cancelled) toast.error(t("automation.chat.load_failed")); });
    return () => { cancelled = true; };
  }, [requestedJobId, accountId, setSearchParams]);

  const now = new Date();
  const [calMonth, setCalMonth] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [calEvents, setCalEvents] = useState<CalendarEvent[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);

  const reloadJobs = useCallback(async () => {
    const [j, r] = await Promise.all([listAutomationJobs(accountId), listAutomationRuns(accountId)]);
    setJobs(j);
    setRuns(r);
  }, [accountId]);

  useEffect(() => {
    void reloadJobs();
  }, [reloadJobs]);

  const refreshCatalog = useCallback(async () => {
    const state = useOpenworkStore.getState();
    const ws = selectActiveWorkspace(state) ?? state.workspaces[0];
    if (ws) {
      try {
        await refreshWorkspaceModels(ws.id);
      } catch {
        // 请求失败时仍读上一份成功目录。
      }
    }
    try {
      const localModels = await listModels();
      setAvailableModels(automationSelectableModelValues(localModels));
    } catch {
      // 目录没拉到时保持未就绪，避免把仍可用的任务误标成下架。
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // 下架发生在云端。打开本页立刻重拉目录；停在本页时每 30 秒再拉一次。
    const readCatalog = async () => {
      try {
        const localModels = await listModels();
        if (!cancelled) setAvailableModels(automationSelectableModelValues(localModels));
      } catch {
        // 目录没拉到时保持未就绪，避免把仍可用的任务误标成下架。
      }
    };
    void refreshCatalog();
    const onInvalidate = () => {
      void readCatalog();
    };
    window.addEventListener(workspaceModelsInvalidatedEvent, onInvalidate);
    return () => {
      cancelled = true;
      window.removeEventListener(workspaceModelsInvalidatedEvent, onInvalidate);
    };
  }, [refreshCatalog]);

  useEffect(() => {
    const refresh = () => {
      setScheduleNow(Date.now());
      void reloadJobs();
      if (document.visibilityState === "visible") void refreshCatalog();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const id = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reloadJobs, refreshCatalog]);

  useEffect(() => {
    const cb = () => void reloadJobs();
    window.addEventListener("automation-run-done", cb);
    return () => window.removeEventListener("automation-run-done", cb);
  }, [reloadJobs]);

  const reloadCalendar = useCallback(async () => {
    const from = new Date(calMonth.year, calMonth.month - 1, 1).getTime();
    const to = new Date(calMonth.year, calMonth.month + 2, 0, 23, 59).getTime();
    setCalEvents(await getCalendarEvents(accountId, from, to));
  }, [accountId, calMonth]);

  useEffect(() => {
    if (view === "calendar") void reloadCalendar();
  }, [view, reloadCalendar]);

  // 倒序全量;显示限量由运行记录列表滚近底部再追加(全量渲染有性能风险,runs 只增不减)。
  const sortedRuns = useMemo(() => sortRunsByTsDesc(runs), [runs]);
  const jobsById = useMemo(() => new Map(jobs.map((j) => [j.id, j])), [jobs]);

  const enabledJobCount = useMemo(() => jobs.filter((job) => job.enabled).length, [jobs]);
  // 分类与搜索叠加的过滤规则在 task-filter（纯函数，可单测）。
  const visibleJobs = useMemo(
    () => filterJobs(jobs, category, keyword),
    [jobs, category, keyword],
  );

  // 模型下架后的关闭与手动从开到关相同：写入 enabled=false，不走数量校验。
  // 调度看到 enabled===false 就不再到点执行。试运行不看开关，仍可点。
  // 编辑弹窗打开时先不写，避免和正在保存的新模型抢启用状态。
  useEffect(() => {
    if (createOpen) return;
    const ids = automationJobIdsToTurnOffForDelistedModel(jobs, availableModels);
    if (ids.length === 0) return;
    let cancelled = false;
    void (async () => {
      const latest = await listAutomationJobs(accountId).catch(() => []);
      if (cancelled) return;
      const closing = automationJobIdsToTurnOffForDelistedModel(latest, availableModels);
      await Promise.all(closing.map((jobId) => setAutomationEnabled(accountId, jobId, false)));
      if (!cancelled && closing.length > 0) void reloadJobs();
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, availableModels, createOpen, jobs, reloadJobs]);

  const handleEdit = (job: AutomationJob) => {
    setTemplatePrefill(job);
    setCreateOpen(true);
  };

  const handleToggle = async (job: AutomationJob) => {
    // 已过执行期（单次跑完 / 有效期结束）不能再启用：提示先改执行时间，并直接进编辑。
    // 卡片开关不再 disabled，否则点了没有任何反馈，用户会以为开关坏了。
    if (automationJobExpired(job, Date.now())) {
      toast.warning(t("automation.expired_reselect"));
      handleEdit(job);
      return;
    }
    // 模型仍下架时不能从关打开：提示重选并进入编辑，不写成开启。
    const modelOffShelf = automationSelectedModelOffShelf({
      model: job.model ?? "",
      modelsReady: availableModels !== null,
      availableValues: availableModels ?? [],
    });
    if (modelOffShelf) {
      toast.warning(t("automation.model_off_shelf_reselect"));
      handleEdit(job);
      return;
    }
    // 启用视同提交生效（JZA-MW-2026.01.10 对齐口径）：复用数量限额校验，超限 toast、
    // 开关弹回（Toggle 受控于 job.enabled，不落库即回弹）。停用只减名额，不校验。
    if (!job.enabled) {
      const existing = await listAutomationJobs(accountId).catch(() => []);
      const violation = validateAutomationTaskCountLimits(existing, { ...job, enabled: true }, Date.now());
      if (violation) {
        toast(
          t(
            violation.kind === "active-count"
              ? "automation.toggle_limit_active_count"
              : "automation.modal.limit_timepoint_count",
            { limit: violation.limit },
          ),
        );
        return;
      }
    }
    await setAutomationEnabled(accountId, job.id, !job.enabled);
    void reloadJobs();
  };

  // 删除任务需二次确认（hi-fi 删除确认弹窗）——永久删除 + 停止后续运行，避免误删。
  const handleDelete = (job: AutomationJob) => setPendingDeleteJob(job);

  /**
   * 该任务历次运行产生的会话(去重)。取 job.sessionIds ∪ run 记录:
   * - job.sessionIds 是持久映射,即使用户先删掉了「已完成」里的运行记录也还在;
   * - run 记录用于兼容此字段上线前创建的老任务。
   * 绑定用户空间或回落 scratch 空间的任务没有 autoWorkspaceId,删空间的逻辑覆盖不到,
   * 故必须按会话逐个删,否则永远残留在侧边栏。
   */
  const relatedSessionsOf = useCallback(
    (jobId: string): Array<{ sessionId: string; workspaceId: string }> => {
      const out: Array<{ sessionId: string; workspaceId: string }> = [];
      const seen = new Set<string>();
      const add = (sessionId?: string, workspaceId?: string) => {
        if (!sessionId || !workspaceId) return;
        const key = `${workspaceId}::${sessionId}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ sessionId, workspaceId });
      };
      for (const link of jobsById.get(jobId)?.sessionIds ?? []) add(link.sessionId, link.workspaceId);
      for (const run of runs) if (run.jobId === jobId) add(run.sessionId, run.workspaceId);
      return out;
    },
    [jobsById, runs],
  );

  /** 删除一批会话（best-effort，单个失败不阻断其余）。 */
  const deleteSessions = useCallback(async (targets: Array<{ sessionId: string; workspaceId: string }>) => {
    if (targets.length === 0) return;
    try {
      const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
      if (!normalizedBaseUrl) return;
      const client = createOpenworkServerClient({ baseUrl: normalizedBaseUrl, token: resolvedToken || undefined });
      for (const target of targets) {
        try {
          await client.deleteSession(target.workspaceId, target.sessionId);
        } catch {
          // Best-effort per session.
        }
      }
    } catch {
      /* best-effort：会话清理失败不阻断删除流程 */
    }
  }, []);

  /** 删除单个任务的完整级联清理：会话 → 运行历史 → 任务（best-effort）。
   *  数据空间（workspace）保留不删，因为多个任务可能共享同一个 autoWorkspaceId，
   *  删空间会导致同空间下其他任务的执行环境丢失。 */
  const cleanupJob = useCallback(async (job: AutomationJob) => {
    const relatedSessions = relatedSessionsOf(job.id);
    // 先删会话:此时 job.sessionIds / run 记录都还在,能拿到完整的会话列表。
    await deleteSessions(relatedSessions);
    // 清掉该任务的运行历史,否则「跳转至任务」会指向已删除的会话。
    await deleteAutomationRunsForJob(accountId, job.id).catch(() => undefined);
    await deleteAutomationJob(accountId, job.id);
    // 后端删除成功后同步刷新相关工作空间的对话列表。
    notifyWorkspaceSessionsChanged(relatedSessions.map((target) => target.workspaceId));
  }, [accountId, deleteSessions, relatedSessionsOf]);

  const confirmDelete = async () => {
    if (!pendingDeleteJob) return;
    await cleanupJob(pendingDeleteJob);
    setPendingDeleteJob(null);
    void reloadJobs();
  };

  /** 批量删除：只删勾选的任务，逐个走同一套级联清理。 */
  const confirmBatchDelete = async () => {
    const targets = selectedJobIds
      .map((jobId) => jobsById.get(jobId))
      .filter((job): job is AutomationJob => Boolean(job));
    for (const job of targets) await cleanupJob(job);
    setSelectedJobIds([]);
    setPendingBatchDelete(false);
    setBatchMode(false);
    void reloadJobs();
  };

  const toggleSelectJob = (jobId: string) => {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId],
    );
  };

  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedJobIds([]);
  };

  /** 卡片「查看运行记录」：进入运行记录，并只看这一个任务。状态回到全部，避免沿用上次的状态筛选。 */
  const openTaskRuns = (jobId: string) => {
    setRunStatus("all");
    setRunJobId(jobId);
    setTab("runs");
  };

  /** 顶部「运行记录」：不沿用上一次筛选。两个下拉都回到全部，列表展示全部记录。 */
  const openAllRuns = () => {
    setRunStatus("all");
    setRunJobId(undefined);
    setTab("runs");
  };

  // 试运行 (已安排行) / 补跑任务 (失败结果行): run the job immediately. The runner's
  // `automation-run-done` event triggers a reload, so the new run appears automatically.
  const handleRunNow = (job: AutomationJob) => {
    toast.info(t("automation.run_triggered", { name: job.name }));
    void runJobNow(accountId, job).catch((e) => {
      console.error(t("automation.trial_run_failed"), e);
      toast.error(t("automation.run_failed", { name: job.name }));
    });
  };

  // 删除运行记录需二次确认:它会连带删除该次运行产生的对话(不可恢复)。
  const handleDeleteRun = (run: AutomationRun) => setPendingDeleteRun(run);

  /** 单条与批量删除共用：先删对话、摘掉任务上的会话映射，再删运行记录。
   *  隔离会话与复用会话一致：共用会话被删后，下一次执行会在同一空间重新建会话。 */
  const deleteRunCascade = async (run: AutomationRun) => {
    const job = jobsById.get(run.jobId);
    const sessionId = run.sessionId;
    const relatedSessions =
      !sessionId || !run.workspaceId
        ? []
        : [{ sessionId, workspaceId: run.workspaceId }];
    // 先删对话,再删记录 —— 反过来的话拿不到 sessionId 了。
    await deleteSessions(relatedSessions);
    // 该会话已删除,把任务上的持久映射同步摘掉,避免之后删任务时重复请求已删会话。
    // 复用会话也摘：否则下一次执行会按映射接续到已删除的会话；摘掉后 runner 自动新建并重绑。
    if (job && sessionId) {
      await unlinkAutomationJobSession(accountId, job.id, sessionId).catch(() => undefined);
    }
    try {
      await deleteAutomationRun(accountId, run.jobId, run.ts);
    } catch (e) {
      console.error(t("automation.delete_run_failed"), e);
    }
    notifyWorkspaceSessionsChanged(relatedSessions.map((target) => target.workspaceId));
  };

  const confirmDeleteRun = async () => {
    if (!pendingDeleteRun) return;
    await deleteRunCascade(pendingDeleteRun);
    setPendingDeleteRun(null);
    void reloadJobs();
  };

  // 运行记录批量态：进入/退出、勾选、全选（跳过运行中）、二次确认后逐条物理删除。
  const exitRunBatchMode = () => {
    setRunBatchMode(false);
    setSelectedRunKeys([]);
  };

  const toggleRunSelection = (key: string) => {
    setSelectedRunKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
  };

  const selectedRuns = useMemo(() => {
    const keys = new Set(selectedRunKeys);
    return sortedRuns.filter((run) => keys.has(automationRunKey(run)));
  }, [sortedRuns, selectedRunKeys]);

  const requestBatchRunDelete = () => {
    if (selectedRuns.length === 0) {
      toast.warning(t("automation.run_batch_none"));
      return;
    }
    setPendingBatchRunDelete(true);
  };

  const confirmBatchRunDelete = async () => {
    const targets = selectedRuns;
    for (const run of targets) {
      await deleteRunCascade(run);
    }
    setPendingBatchRunDelete(false);
    exitRunBatchMode();
    void reloadJobs();
  };

  const openCustom = () => {
    setTemplatePrefill(null);
    setCreateOpen(true);
  };

  const openTemplate = (tpl: AutomationTemplate) => {
    setTemplatePrefill({
      name: tpl.name,
      prompt: tpl.prompt,
      cron: presetToCron(tpl.schedule),
      mode: "craft",
    });
    setCreateOpen(true);
  };

  const pendingDeleteJobSessionCount = pendingDeleteJob
    ? relatedSessionsOf(pendingDeleteJob.id).length
    : 0;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--mw-home-page)]">
      {/* 容器 119023：模块画布，面板仅左上圆角 20。深色 #191B1F（534:27027）。模块垫固定 24。 */}
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[20px] bg-[var(--mw-home-pane)] [font-family:var(--mw-font-family-cn)] [--mw-module-pad-x:24px]">
      <header className="mw-module-pe flex shrink-0 items-center justify-between gap-6 ps-6 pt-[30px] pb-0">
        <div className="flex min-w-0 items-center gap-10">
          <ModuleCollapsedHeaderActions />
          <div className="flex items-center gap-6" role="tablist">
            <TopTab active={tab === "tasks"} onClick={() => setTab("tasks")}>
              {t("automation.tab_tasks")}
            </TopTab>
            <TopTab active={tab === "runs"} onClick={openAllRuns}>
              {t("automation.tab_runs")}
            </TopTab>
            </div>
            {SHOW_VIEW_SWITCHER ? (
              <div className="flex items-center gap-0.5 rounded-lg border border-[var(--mw-gray-7)] p-0.5">
                <ViewTab active={view !== "calendar"} onClick={() => setView("list")} icon={List} label={t("automation.view_list")} />
                <ViewTab active={view === "calendar"} onClick={() => setView("calendar")} icon={CalendarDays} label={t("automation.view_calendar")} />
              </div>
            ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {tab === "tasks" ? (
            jobs.length > 0 ? (
              <>
                <TaskSearchBox value={keyword} onChange={setKeyword} />
            <button
              type="button"
                  onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
                  className="flex h-10 w-[96px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--mw-brand)] bg-white text-[16px] leading-6 font-normal text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-bg)] dark:border-transparent dark:bg-[var(--mw-home-page)] dark:text-[var(--mw-gray-1)] dark:hover:bg-[var(--mw-settings-card-surface)]"
            >
                  {t("automation.batch_manage")}
            </button>
              </>
            ) : null
          ) : (
            /* 运行记录 tab：筛选用自己的工具条，放在页头这一行，不再占第二行；
               该 tab 下也没有「新建」（新建只在定时任务页有意义）。 */
            <RunRecordsToolbar
              status={runStatus}
              onStatus={setRunStatus}
              jobId={runJobId}
              onJobId={setRunJobId}
              jobs={jobs}
              batchMode={runBatchMode}
              onToggleBatchMode={() => (runBatchMode ? exitRunBatchMode() : setRunBatchMode(true))}
            />
          )}
          {tab === "tasks" ? (
            <>
          {/* 新建 ▾：手动新建 / 从任务新建 / 从模板新建（MasterGo 141 宽面板）。 */}
            <DropdownMenu>
            <DropdownMenuTrigger className="flex h-10 w-[110px] shrink-0 items-center justify-center gap-1 rounded-[4px] bg-[var(--mw-brand)] text-[16px] text-white">
              <Plus className="size-[18px]" />
              {t("automation.chat.add")}
              <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={6}
              className="flex w-[122px] min-w-[122px] max-w-[122px] flex-col gap-2 overflow-hidden rounded-[4px] bg-white px-2 py-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:bg-[var(--mw-dropdown-surface)]"
              >
                <DropdownMenuItem className={AUTOMATION_ADD_MENU_ITEM_CLASS} onClick={openCustom}>
                  <SquarePen className="size-4" stroke="currentColor" />
                  {t("automation.chat.manual")}
                </DropdownMenuItem>
                <DropdownMenuItem className={AUTOMATION_ADD_MENU_ITEM_CLASS} onClick={openFromTask}>
                  <MessageSquarePlus className="size-4" stroke="currentColor" />
                  {t("automation.chat.from_task")}
                </DropdownMenuItem>
              <DropdownMenuItem className={AUTOMATION_ADD_MENU_ITEM_CLASS} onClick={() => setTemplatePickerOpen(true)}>
                <LayoutTemplate className="size-4" stroke="currentColor" />
                {t("automation.chat.from_template")}
              </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            </>
          ) : null}
          </div>
      </header>

      <div className="mw-module-px flex min-h-0 flex-1 flex-col overflow-auto pb-6 pt-6">
        {view === "calendar" ? (
          <CalendarView
            year={calMonth.year}
            month={calMonth.month}
            events={calEvents}
            onPrev={() => setCalMonth((m) => prevMonth(m))}
            onNext={() => setCalMonth((m) => nextMonth(m))}
            onToday={() => setCalMonth({ year: now.getFullYear(), month: now.getMonth() })}
            onSelectEvent={setSelectedEvent}
            selectedEvent={selectedEvent}
            onCloseEvent={() => setSelectedEvent(null)}
          />
        ) : (
          <>
          <div className={tab === "runs" ? "flex min-h-0 flex-1 flex-col" : undefined} hidden={tab !== "runs"}>
          <RunsSection
            runs={sortedRuns}
            jobsById={jobsById}
            availableModels={availableModels}
            runStatus={runStatus}
            runJobId={runJobId}
            active={tab === "runs"}
            onDeleteRun={handleDeleteRun}
            onRunNow={handleRunNow}
            onViewDetail={setFailureRun}
            batchMode={runBatchMode}
            selectedRunKeys={selectedRunKeys}
            onToggleRun={toggleRunSelection}
            onSelectAllRuns={setSelectedRunKeys}
            onRequestBatchDelete={requestBatchRunDelete}
          />
          </div>
          {tab === "tasks" ? (jobs.length === 0 ? (
          <EmptyTasks onUseTemplate={openTemplate} />
        ) : (
          <>
            <CategoryTabs
              category={category}
              onChange={setCategory}
              total={jobs.length}
              enabled={enabledJobCount}
            />
            {batchMode ? (
              <BatchBar
                allSelected={visibleJobs.length > 0 && selectedJobIds.length === visibleJobs.length}
                selectedCount={selectedJobIds.length}
                onSelectAll={() => setSelectedJobIds(visibleJobs.map((job) => job.id))}
                onDelete={() => setPendingBatchDelete(true)}
                onExit={exitBatchMode}
              />
            ) : null}
            {visibleJobs.length === 0 ? (
              /* 搜不到结果 / 分类为空：按设计稿居中显示插画 + 说明，不用虚线框。 */
              <div className="flex flex-1 items-center justify-center py-16">
                <EmptyStateBlock
                  message={
                    keyword.trim()
                      ? t("automation.filter_empty_keyword")
                      : t("automation.filter_empty_category")
                  }
                />
              </div>
            ) : (
              // 任务卡网格：以设计稿卡宽 367 为基准随容器宽度自动涨列（1134→3 列、1611→4 列），
              // 窄容器用 min(367px,100%) 退化为单列，不会横向溢出。
              <div className="mt-4 grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(367px,100%),1fr))]">
                {visibleJobs.map((job) => (
                  <TaskCard
                    key={job.id}
                    job={job}
                    now={scheduleNow}
                    availableModels={availableModels}
                    onEdit={() => handleEdit(job)}
                    onToggle={() => void handleToggle(job)}
                    onRunNow={() => handleRunNow(job)}
                    onDelete={() => handleDelete(job)}
                    onViewRuns={() => openTaskRuns(job.id)}
                    {...(batchMode
                      ? {
                          selection: {
                            checked: selectedJobIds.includes(job.id),
                            onToggle: () => toggleSelectJob(job.id),
                          },
                        }
                      : {})}
                  />
                ))}
              </div>
            )}
          </>
        )) : null}
          </>
        )}
      </div>
      </div>

      {createOpen ? (
        <CreateAutomationModal
          prefill={templatePrefill}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            // 模板链路（空态模板卡 / 从模板新建弹窗）保存后回到任务列表，新任务立即可见。
            setView("list");
            setTab("tasks");
            void reloadJobs();
          }}
        />
      ) : null}

      {templatePickerOpen ? (
        <TemplatePickerDialog
          onClose={() => setTemplatePickerOpen(false)}
          onUse={(template) => {
            setTemplatePickerOpen(false);
            openTemplate(template);
          }}
        />
      ) : null}

      {failureRun ? (
        <FailureDetailModal
          run={failureRun}
          jobName={jobsById.get(failureRun.jobId)?.name ?? failureRun.jobName}
          onClose={() => setFailureRun(null)}
        />
      ) : null}

      <MwConfirmDialog
        nested={false}
        open={pendingDeleteJob !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteJob(null);
        }}
        title={
          pendingDeleteJob
            ? t("automation.confirm_delete_job_title")
            : t("common.delete")
        }
        description={
          pendingDeleteJob
            ? `${t("automation.confirm_delete_job_intro", { name: pendingDeleteJob.name })}${
                pendingDeleteJobSessionCount > 0
                  ? t("automation.confirm_delete_job_with_sessions", {
                      sessionCount: pendingDeleteJobSessionCount,
                    })
                  : ""
              }`
            : undefined
        }
        tone="danger"
        size="xl"
        showClose
        onConfirm={() => void confirmDelete()}
      />

      <MwConfirmDialog
        nested={false}
        open={pendingBatchDelete}
        onOpenChange={(open) => {
          if (!open) setPendingBatchDelete(false);
        }}
        title={t("automation.batch_confirm_title", { count: selectedJobIds.length })}
        description={t("automation.batch_confirm_desc")}
        tone="danger"
        size="xl"
        showClose
        onConfirm={() => void confirmBatchDelete()}
      />

      <RunDeleteConfirmDialog
        open={pendingDeleteRun !== null}
        title={t("automation.run_batch_confirm_title")}
        onClose={() => setPendingDeleteRun(null)}
        onConfirm={() => void confirmDeleteRun()}
      />

      <RunDeleteConfirmDialog
        open={pendingBatchRunDelete}
        title={t("automation.run_batch_confirm_title")}
        onClose={() => setPendingBatchRunDelete(false)}
        onConfirm={() => void confirmBatchRunDelete()}
      />
    </div>
  );
}

/** 运行记录删除二次确认（设计稿 486×192）：标题 18/26、正文 14/26 均居中，
 *  底栏两枚 88×36 按钮间距 16，右上角关闭钮可视 12×12（距右 30、距顶 33）。
 *  批量删除与单条删除共用同一套内容，只有标题文案不同。 */
function RunDeleteConfirmDialog({
  open,
  title,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="w-[min(486px,calc(100%-2rem))] max-w-[486px] gap-0 rounded-[8px] bg-[var(--mw-dialog-surface)] px-6 py-6 text-[var(--mw-gray-1)]"
      >
        <DialogTitle className="text-center text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">
          {title}
        </DialogTitle>
        <button
          type="button"
          aria-label={t("mw_settings.common.close")}
          onClick={onClose}
          className="absolute end-6 top-[27px] flex size-6 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-hover)]"
        >
          <X className="size-6" strokeWidth={1.5} />
        </button>
        <p className="pt-6 pb-8 text-center text-[14px] font-normal leading-[26px] text-[var(--mw-gray-2)]">
          {t("automation.run_batch_confirm_desc")}
        </p>
        <div className="flex justify-center gap-4">
          <button
            type="button"
            onClick={onClose}
            className="h-9 min-w-[88px] rounded-[4px] border border-[var(--mw-gray-6)] bg-white px-4 text-[14px] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] dark:border-[var(--mw-divider)] dark:bg-transparent"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-9 min-w-[88px] rounded-[4px] bg-[var(--mw-error)] px-4 text-[14px] text-white transition-colors hover:bg-[var(--mw-error-hover)]"
          >
            {t("automation.run_delete_confirm_action")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ViewTab({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: LucideIcon; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
        active ? "bg-[var(--mw-brand)] text-white" : "text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
      }`}
    >
      <Icon className="size-3.5" /> {label}
    </button>
  );
}

/** Content region on the shared white pane — no nested gray/white card. */
function ContentCard({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-full flex-1 flex-col">{children}</div>;
}

/** 顶部 tab：定时任务 / 运行记录（MasterGo 20/28，选中深色中黑、未选中灰）。 */
function TopTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={
        active
          ? "text-[20px] leading-[28px] font-medium text-[var(--mw-gray-1)] dark:text-dls-text"
          : "text-[20px] leading-[28px] font-normal text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-1)]"
      }
    >
      {children}
                </button>
  );
}

/** 搜索框（MasterGo 280×40、圆角 3、边框 Gray7；有内容时右侧出现清空按钮）。 */
function TaskSearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const showExpanded = focused || value.length > 0;

                  return (
    <div
      className={cn(
        "flex h-10 shrink-0 items-center gap-2 rounded-[3px] border transition-colors overflow-hidden",
        showExpanded
          ? "w-[280px] border-[var(--mw-gray-7)] bg-white px-2 py-[7px] focus-within:border-[var(--mw-brand)] dark:border-transparent dark:bg-[var(--mw-home-page)] dark:focus-within:border-[var(--mw-brand)]"
          : "w-10 border-transparent px-0 py-0 hover:text-[var(--mw-gray-2)]",
      )}
      onClick={() => !showExpanded && inputRef.current?.focus()}
    >
      <Search className={cn("shrink-0", showExpanded ? "size-4 text-[var(--mw-gray-3)]" : "size-5 text-[var(--mw-gray-3)]")} />
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={showExpanded ? t("automation.search_placeholder") : ""}
        className={cn(
          "bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] transition-opacity",
          showExpanded ? "min-w-0 flex-1 opacity-100" : "w-0 opacity-0 pointer-events-none",
        )}
      />
      {showExpanded && value ? (
                <button
                  type="button"
          onClick={(e) => { e.stopPropagation(); onChange(""); }}
          aria-label={t("automation.clear_search")}
          className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-4)] transition-colors hover:text-[var(--mw-gray-2)]"
                >
          <XCircle className="size-4" />
                </button>
              ) : null}
    </div>
  );
}

/** 分类页签：全部 / 已启用 / 已暂停，标签后带实时数量。 */
function CategoryTabs({
  category,
  onChange,
  total,
  enabled,
}: {
  category: TaskCategory;
  onChange: (category: TaskCategory) => void;
  total: number;
  enabled: number;
}) {
  const tabs: Array<{ key: TaskCategory; label: string }> = [
    { key: "all", label: t("automation.category_all", { count: total }) },
    { key: "enabled", label: t("automation.category_enabled", { count: enabled }) },
    { key: "paused", label: t("automation.category_paused", { count: total - enabled }) },
  ];
  return (
    <div className="flex shrink-0 items-center gap-2" data-testid="automation-category-tabs">
      {tabs.map((tab) => (
      <button
          key={tab.key}
        type="button"
          onClick={() => onChange(tab.key)}
          className={`h-9 rounded-[4px] border px-3 text-[14px] leading-[22px] transition-colors ${
            category === tab.key
              ? "border-[var(--mw-brand)] bg-white font-medium text-[var(--mw-brand)] dark:bg-[var(--mw-workspace-tab-active-bg)] dark:text-[var(--mw-brand)]"
              : "border-transparent font-normal text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
          }`}
        >
          {tab.label}
      </button>
      ))}
    </div>
  );
}

/** 批量栏：只做删除（全选 / 已选 N 项 / 删除 / 退出）。 */
function BatchBar({
  allSelected,
  selectedCount,
  onSelectAll,
  onDelete,
  onExit,
}: {
  allSelected: boolean;
  selectedCount: number;
  onSelectAll: () => void;
  onDelete: () => void;
  onExit: () => void;
}) {
  return (
    <div
      className="mt-4 flex h-12 shrink-0 items-center gap-4 rounded-[4px] bg-[var(--mw-gray-9)] px-4 dark:bg-[var(--mw-home-page)]"
      data-testid="automation-batch-bar"
    >
        <button
          type="button"
        onClick={onSelectAll}
        className="h-8 rounded-[4px] border border-[var(--mw-gray-6)] bg-white px-3 text-[14px] leading-[22px] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-transparent"
        disabled={allSelected}
        >
        {t("automation.batch_select_all")}
        </button>
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
        {t("automation.batch_selected", { count: selectedCount })}
          </span>
      <div className="ml-auto flex items-center gap-3">
        <button
          type="button"
          onClick={onDelete}
          disabled={selectedCount === 0}
          className="h-8 rounded-[4px] border border-[var(--mw-error)] px-3 text-[14px] leading-[22px] text-[var(--mw-error)] transition-colors hover:bg-[var(--mw-error-surface)] disabled:cursor-not-allowed disabled:border-[var(--mw-gray-6)] disabled:text-[var(--mw-gray-4)]"
        >
          {t("automation.batch_delete")}
                </button>
        <button
          type="button"
          onClick={onExit}
          className="h-8 rounded-[4px] border border-[var(--mw-gray-6)] bg-white px-3 text-[14px] leading-[22px] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] dark:bg-transparent"
        >
          {t("automation.batch_exit")}
                </button>
        </div>
      </div>
  );
}

/** 空态图文块：插画 202×120 + 8px + 说明（合计 150 高，MasterGo）。
 *  文字不烘进 SVG——三种文案（暂无定时任务 / 没有匹配的任务 / 当前筛选下没有任务）要能分别显示，
 *  也要走 i18n 与无障碍朗读，所以插画只放图，文案仍是真实文本节点。 */
function EmptyStateBlock({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <img src={emptyIllustration} alt="" width={202} height={120} className="select-none" />
      <p className="m-0 text-[14px] leading-[22px] text-[var(--mw-gray-4)]">{message}</p>
    </div>
  );
}

/** 空态：插画 +「暂无定时任务」，下面接「试试这些常用任务」6 张模板卡。 */
function EmptyTasks({ onUseTemplate }: { onUseTemplate: (template: AutomationTemplate) => void }) {
  return (
    <div className="flex min-h-full flex-1 flex-col" data-testid="automation-empty">
      {/* 空态按设计稿顶对齐：插画 + 文案，下面接模板区，不做整屏垂直居中。 */}
      <EmptyStateBlock message={t("automation.no_tasks")} />
      <section className="mt-12 flex flex-col gap-4">
        <h3 className="m-0 flex items-center gap-1.5 text-[14px] leading-[22px] font-normal text-[var(--mw-gray-2)]">
          <ListChecks className="size-4" />
          {t("automation.try_common_tasks")}
        </h3>
        <TemplateGrid onUse={onUseTemplate} />
      </section>
    </div>
  );
}

/** 追加下一页前先转这一小段，让底部的加载提示能被看见。数据已在本地，不必等网络。 */
const RUN_PAGE_APPEND_DELAY_MS = 400;

/** 运行记录：筛选后按时间倒序，先显示 20 条，列表滚近底部再追加。
 *  筛选条件由页头工具栏持有（与「定时任务」工具栏同一行），这里只负责过滤与渲染。
 *  表头不进滚动区。页签未打开时不追加，避免在看不见时把记录一次展完。 */
function RunsSection({
  runs,
  jobsById,
  availableModels,
  runStatus,
  runJobId,
  active,
  onDeleteRun,
  onRunNow,
  onViewDetail,
  batchMode,
  selectedRunKeys,
  onToggleRun,
  onSelectAllRuns,
  onRequestBatchDelete,
}: {
  runs: AutomationRun[];
  jobsById: Map<string, AutomationJob>;
  availableModels: readonly string[] | null;
  runStatus: AutomationRunStatusFilter;
  runJobId?: string;
  active: boolean;
  onDeleteRun: (run: AutomationRun) => void;
  onRunNow: (job: AutomationJob) => void;
  onViewDetail: (run: AutomationRun) => void;
  batchMode: boolean;
  selectedRunKeys: readonly string[];
  onToggleRun: (key: string) => void;
  onSelectAllRuns: (keys: string[]) => void;
  onRequestBatchDelete: () => void;
}) {
  const [visibleCount, setVisibleCount] = useState(RUN_LIST_PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const appendTimerRef = useRef(0);
  const filteredRuns = useMemo(
    () => filterAutomationRuns(runs, { status: runStatus, jobId: runJobId }),
    [runs, runStatus, runJobId],
  );
  const filteredLengthRef = useRef(filteredRuns.length);
  filteredLengthRef.current = filteredRuns.length;
  const cancelAppend = () => {
    window.clearTimeout(appendTimerRef.current);
    loadingMoreRef.current = false;
    setLoadingMore(false);
  };
  // 筛选条件一变就回到前 20 条并回到列表顶部。刷新记录不收回已展开的条数。
  useEffect(() => {
    cancelAppend();
    setVisibleCount(RUN_LIST_PAGE_SIZE);
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
  }, [runStatus, runJobId]);
  const visibleRuns = useMemo(() => filteredRuns.slice(0, visibleCount), [filteredRuns, visibleCount]);
  // 批量态只允许勾已结束的记录：运行中/排队中的记录置灰，全选也跳过。
  const selectableRunKeys = useMemo(
    () => filteredRuns.filter(isAutomationRunDeletable).map(automationRunKey),
    [filteredRuns],
  );
  const selectedRunKeySet = useMemo(() => new Set(selectedRunKeys), [selectedRunKeys]);
  const allRunsSelected =
    selectableRunKeys.length > 0 && selectableRunKeys.every((key) => selectedRunKeySet.has(key));
  const toggleAllRuns = () => onSelectAllRuns(allRunsSelected ? [] : selectableRunKeys);
  const appendIfNearEnd = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !active || loadingMoreRef.current || visibleCount >= filteredLengthRef.current) return;
    if (!shouldAppendRunPage(el)) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    appendTimerRef.current = window.setTimeout(() => {
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setVisibleCount((count) => Math.min(count + RUN_LIST_PAGE_SIZE, filteredLengthRef.current));
    }, RUN_PAGE_APPEND_DELAY_MS);
  }, [active, visibleCount]);
  // 首屏装不满、或追加后底部仍在视口里时，没有滚动事件，这里再量一次。
  useEffect(() => {
    appendIfNearEnd();
    return () => {
      window.clearTimeout(appendTimerRef.current);
      loadingMoreRef.current = false;
      setLoadingMore(false);
    };
  }, [appendIfNearEnd]);
  return (
    <section data-testid="automation-run-list" className="flex min-h-0 flex-1 flex-col">
      {filteredRuns.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center pb-16">
          <img src={recordEmptyIllustration} alt={t("automation.no_runs")} width={202} height={150} className="select-none dark:hidden" />
          <img src={recordEmptyIllustrationDark} alt="" width={202} height={150} className="hidden select-none dark:block" />
        </div>
      ) : (
        <>
          <div
            role="row"
            className="grid h-[50px] shrink-0 grid-cols-4 items-center gap-3 border-b border-[var(--mw-table-row-divider)] px-1 text-[14px] font-semibold leading-5 text-[var(--mw-gray-1)] dark:border-[var(--mw-home-page)]"
          >
            <span>{t("automation.run_col_name")}</span>
            <span>{t("automation.run_col_status")}</span>
            <span>{t("automation.run_col_time")}</span>
            <span>{t("automation.run_col_actions")}</span>
          </div>
          <div ref={scrollRef} onScroll={appendIfNearEnd} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {visibleRuns.map((run, index) => {
              const rowJob = jobsById.get(run.jobId);
              return (
                <RunRecordRow
                  key={`${run.jobId}:${run.ts}:${index}`}
                  run={run}
                  job={rowJob}
                  availableModels={availableModels}
                  onDelete={() => onDeleteRun(run)}
                  onRerun={rowJob ? () => onRunNow(rowJob) : undefined}
                  onViewDetail={() => onViewDetail(run)}
                  selection={
                    batchMode
                      ? {
                          checked: selectedRunKeySet.has(automationRunKey(run)),
                          onToggle: () => onToggleRun(automationRunKey(run)),
                        }
                      : undefined
                  }
                />
              );
            })}
            {loadingMore ? (
              <div className="flex items-center justify-center gap-2 py-3 text-[14px] leading-5 text-[var(--mw-gray-4)]" role="status">
                <Loader2 className="size-4 animate-spin" />
                {t("automation.run_loading_more")}
              </div>
            ) : null}
          </div>
        </>
      )}
      {batchMode ? (
        /* 底部固定操作条：全选（跳过运行中）+ 已选中 N 项 + 删除。 */
        <div
          data-testid="automation-run-batch-bar"
          className="flex shrink-0 items-center gap-3 border-t border-[var(--mw-section-divider)] px-4 py-4 text-[14px] leading-5 dark:border-[var(--mw-home-page)]"
        >
          <RunCheckbox
            checked={allRunsSelected}
            onToggle={toggleAllRuns}
            ariaLabel={t("automation.run_batch_select_all")}
          />
          <button
            type="button"
            onClick={toggleAllRuns}
            className="text-[var(--mw-gray-2)] transition-colors hover:text-[var(--mw-gray-1)]"
          >
            {t("automation.run_batch_select_all")}
          </button>
          {/* 设计稿 119023：全选与计数之间有一条 1px 竖分隔线。 */}
          <span aria-hidden className="h-[14px] w-px shrink-0 bg-[var(--mw-section-divider)]" />
          <span className="text-[var(--mw-gray-4)]">
            {t("automation.run_batch_selected", { count: selectedRunKeys.length })}
          </span>
          <button
            type="button"
            onClick={onRequestBatchDelete}
            className="ms-auto h-10 min-w-[88px] rounded-[4px] bg-[var(--mw-error)] px-4 text-[14px] text-white transition-colors hover:bg-[var(--mw-error-hover)]"
          >
            {t("common.delete")}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** 执行失败详情弹窗（hi-fi 367:78440「弹窗操作」失败详情）：任务名 + 失败标签/日期 + 摘要 + 运行明细。
 *  取代旧「查看内容一直转圈」——失败原因、摘要、会话引用都在这里静态展示，不再跳进未完成会话。
 *  对齐 hi-fi 367:75303：宽 773，失败 Tag 26px 高带边框/图标，摘要 32px/明细 56px 用 disabled 输入框样式，
 *  footer 居中 194×40 主按钮，全部文案 i18n。基于 Dialog 组件实现，保持与 ModalShell 视觉等价。 */
function FailureDetailModal({ run, jobName, onClose }: { run: AutomationRun; jobName: string; onClose: () => void }) {
  const summary = run.summary?.trim() || t("automation.failure_detail_no_summary");
  const detail = run.error?.trim() || t("automation.failure_detail_no_error");
  const refParts: string[] = [];
  if (run.workspaceId) refParts.push(t("automation.failure_detail_workspace", { id: run.workspaceId }));
  if (run.sessionId) refParts.push(t("automation.failure_detail_session", { id: run.sessionId }));
  const ref = refParts.join(" · ");
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        className="gap-0 p-0 rounded-md"
        style={{ maxWidth: 773 }}
        showCloseButton={false}
      >
        <div className="flex shrink-0 items-center justify-between px-5 py-3.5">
          <DialogTitle className="text-base font-semibold text-dls-text-primary">{jobName}</DialogTitle>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-dls-text-secondary hover:bg-dls-hover">
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
          <p className="mb-6 text-base text-[var(--mw-gray-2)]">
            {t("automation.failure_detail_intro")}
          </p>

          {/* 失败标签 + 失败日期 */}
          <div className="mb-4 flex flex-col gap-2">
            <span className="inline-flex h-[26px] w-fit items-center gap-1 rounded bg-[#FAEDEE] px-2 text-xs text-[#E5616E] ring-1 ring-inset ring-[#EB7C87]">
              <XCircle className="size-3" /> {t("automation.status_failed")}
            </span>
            <span className="text-sm text-[var(--mw-gray-2)]">{formatDateTime(run.ts)}</span>
          </div>

          {/* 摘要 */}
          <div className="mb-4 flex flex-col gap-2">
            <label className="text-base text-[var(--mw-gray-2)]">{t("automation.failure_detail_summary_label")}</label>
            <div
              className="rounded-md border bg-[var(--mw-gray-9)] px-3 py-1 text-[12px] text-[var(--mw-gray-2)]"
              style={{ borderColor: "var(--mw-gray-6)", height: 32, overflowY: "auto" }}
            >
              <div className="truncate">{summary}</div>
            </div>
          </div>

          {/* 运行明细 */}
          <div className="flex flex-col gap-2">
            <label className="text-base text-[var(--mw-gray-2)]">{t("automation.failure_detail_detail_label")}</label>
            <div
              className="rounded-md border bg-[var(--mw-gray-9)] px-3 py-1 text-[12px] text-[var(--mw-gray-2)]"
              style={{ borderColor: "var(--mw-gray-6)", height: 56 }}
            >
              <div className="whitespace-pre-wrap break-all leading-6 h-full overflow-y-auto" style={{ color: "var(--mw-gray-2)" }}>
                {detail}
                {ref ? <div className="break-all text-xs text-[var(--mw-gray-4)]">{ref}</div> : null}
            </div>
            </div>
          </div>
        </div>

        <DialogFooter
          className="justify-center -mx-0 -mb-0 border-t border-dls-border px-5 py-3 rounded-none"
        >
          <div className="flex w-full justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                openIssueFeedbackReport({
                  defaultContent: [summary, detail].filter(Boolean).join("\n"),
                  session:
                    run.workspaceId && run.sessionId
                      ? { workspaceId: run.workspaceId, sessionId: run.sessionId }
                      : null,
                });
              }}
              className="h-10 w-[120px] rounded border text-base transition-colors hover:bg-[var(--mw-gray-9)]"
              style={{ borderColor: "var(--mw-gray-6)", color: "var(--mw-gray-2)" }}
            >
              {t("session.issue_report_label")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-10 w-[194px] rounded text-base text-white transition-colors hover:opacity-90"
              style={{ backgroundColor: "var(--mw-brand)" }}
            >
              {t("automation.confirm_got_it")}
            </button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


function CalendarView({
  year,
  month,
  events,
  onPrev,
  onNext,
  onToday,
  onSelectEvent,
  selectedEvent,
  onCloseEvent,
}: {
  year: number;
  month: number;
  events: CalendarEvent[];
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onSelectEvent: (e: CalendarEvent) => void;
  selectedEvent: CalendarEvent | null;
  onCloseEvent: () => void;
}) {
  const monthEvents = events.filter((e) => {
    const d = new Date(e.ts);
    return d.getFullYear() === year && d.getMonth() === month;
  });
  const stats = {
    planned: monthEvents.filter((e) => e.status === "planned").length,
    completed: monthEvents.filter((e) => e.status === "completed").length,
    failed: monthEvents.filter((e) => e.status === "failed").length,
  };

  const navBtn = "rounded-md border border-[var(--mw-gray-6)] px-2.5 py-1 text-xs font-medium text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]";

  return (
    <ContentCard>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" className={navBtn} onClick={onPrev}>
              {t("automation.prev_month")}
            </button>
            <span className="min-w-[120px] text-center font-medium text-[var(--mw-gray-1)]">
              {t("automation.month_label", { year, month: month + 1 })}
            </span>
            <button type="button" className={navBtn} onClick={onNext}>
              {t("automation.next_month")}
            </button>
            <button type="button" className="px-2.5 py-1 text-xs font-medium text-[var(--mw-gray-3)] hover:text-[var(--mw-brand)]" onClick={onToday}>
              {t("automation.back_to_today")}
            </button>
          </div>
          <div className="text-xs text-[var(--mw-gray-3)]">
            {t("automation.month_stats", { planned: stats.planned, completed: stats.completed, failed: stats.failed })}
          </div>
        </div>

        <CalendarLegend />

        <MonthCalendar year={year} month={month} events={events} onSelectEvent={onSelectEvent} />

        {selectedEvent ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCloseEvent}>
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-dls-surface p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-base font-semibold text-[var(--mw-gray-1)]">{selectedEvent.jobName}</h3>
              <div className="mt-3 space-y-2 text-sm text-[var(--mw-gray-3)]">
                <div>{t("automation.event_status", { status: STATUS_LABELS[selectedEvent.status] ?? selectedEvent.status })}</div>
                <div>{t("automation.event_time", { time: new Date(selectedEvent.ts).toLocaleString() })}</div>
                <div>{t("automation.event_type", { type: selectedEvent.type === "planned" ? t("automation.event_type_planned") : t("automation.event_type_history") })}</div>
                {selectedEvent.durationMs ? <div>{t("automation.event_duration", { duration: Math.round(selectedEvent.durationMs / 1000) })}</div> : null}
                {selectedEvent.error ? <div className="text-[#E5616E]">{t("automation.event_error", { error: selectedEvent.error })}</div> : null}
              </div>
              <div className="mt-4 text-right">
                <button
                  type="button"
                  onClick={onCloseEvent}
                  className="rounded border border-[var(--mw-gray-6)] px-4 py-1.5 text-sm text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
                >
                  {t("automation.close")}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </ContentCard>
  );
}

// ---- helpers ----

function prevMonth(m: { year: number; month: number }) {
  return m.month === 0 ? { year: m.year - 1, month: 11 } : { year: m.year, month: m.month - 1 };
}
function nextMonth(m: { year: number; month: number }) {
  return m.month === 11 ? { year: m.year + 1, month: 0 } : { year: m.year, month: m.month + 1 };
}

/** Map a human schedule label to a cron expression (best-effort). Handles the
 * template schedule strings: 每日 HH:mm / 每周 周X HH:mm / 每月 N日 HH:mm / 工作日. */
function presetToCron(schedule: string): string {
  const tm = schedule.match(/(\d{1,2}):(\d{2})/);
  const min = tm ? parseInt(tm[2], 10) : 0;
  const hour = tm ? parseInt(tm[1], 10) : 9;
  // 每月 N日
  if (schedule.includes("每月")) {
    const dm = schedule.match(/每月\s*(\d{1,2})\s*日/);
    return `${min} ${hour} ${dm ? parseInt(dm[1], 10) : 1} * *`;
  }
  // 工作日
  if (schedule.includes("工作日") && !schedule.includes("法定工作日")) return `${min} ${hour} * * 1-5`;
  // 每周 周X (日/天=0, 一..六=1..6)
  if (schedule.includes("每周") || schedule.includes("周")) {
    const weekMap: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    const wm = schedule.match(/周\s*([日天一二三四五六])/);
    return `${min} ${hour} * * ${wm ? weekMap[wm[1]] : 1}`;
  }
  // 每日 / 每天
  return `${min} ${hour} * * *`;
}
