import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function source(relativePath: string): string {
  return readFileSync(resolve(import.meta.dir, relativePath), "utf8");
}

const automationPageSource = source("./automation-page.tsx");
const runTableSource = source("./automation-run-table.tsx");
const taskCardSource = source("./task-card.tsx");
const templateGridSource = source("./template-grid.tsx");
const uiAtomsSource = source("../shared/ui-atoms.tsx");
const confirmDialogSource = source("../settings/mobilework/components/mw-confirm-dialog.tsx");
const sessionRouteSource = source("../../shell/session-route.tsx");
const cssSource = source("../../../app/index.css");

describe("定时任务页对齐 MasterGo 设计稿", () => {
  test("画布与左上圆角保持与案例库一致", () => {
    expect(automationPageSource).toContain("bg-[var(--mw-home-page)]");
    expect(automationPageSource).toContain("rounded-tl-[20px] bg-[var(--mw-home-pane)]");
    expect(automationPageSource).not.toContain("bg-[#F6F7FD]");
    expect(automationPageSource).not.toContain("rounded-xl bg-white p-6");
  });

  test("顶栏是两个 tab + 40 高工具栏（搜索 / 批量管理 / 新建）", () => {
    // tab：20/28，选中深色中黑
    expect(automationPageSource).toContain('role="tablist"');
    expect(automationPageSource).toContain('t("automation.tab_tasks")');
    expect(automationPageSource).toContain('t("automation.tab_runs")');
    expect(automationPageSource).toContain(
      "text-[20px] leading-[28px] font-medium text-[var(--mw-gray-1)] dark:text-dls-text",
    );
    expect(automationPageSource).toContain("ps-6 pt-[30px]");
    // 筛选漏斗按钮已移除：与下方「全部/已启用/已暂停」分类页签重复
    expect(automationPageSource).not.toContain("function FilterMenu");
    expect(automationPageSource).not.toContain("<Filter className");
    // 搜索框：折叠态只有放大镜，聚焦/有内容时展开成 280×40、圆角 3
    expect(automationPageSource).toContain(
      "flex h-10 shrink-0 items-center gap-2 rounded-[3px] border transition-colors overflow-hidden",
    );
    expect(automationPageSource).toContain(
      "w-[280px] border-[var(--mw-gray-7)] bg-white px-2 py-[7px] focus-within:border-[var(--mw-brand)]",
    );
    expect(automationPageSource).toContain('t("automation.search_placeholder")');
    // 有内容时右侧出现清空按钮（PRD：输入框内有内容时点 x）
    expect(automationPageSource).toContain('t("automation.clear_search")');
    expect(automationPageSource).toContain('e.stopPropagation(); onChange("");');
    expect(automationPageSource).toContain("focus-within:border-[var(--mw-brand)]");
    // 批量管理：96×40 描边
    expect(automationPageSource).toContain(
      "flex h-10 w-[96px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--mw-brand)]",
    );
    // 新建：110×40 实心品牌底 + 下拉
    expect(automationPageSource).toContain(
      "flex h-10 w-[110px] shrink-0 items-center justify-center gap-1 rounded-[4px] bg-[var(--mw-brand)]",
    );
    expect(automationPageSource).toContain('t("automation.chat.manual")');
    expect(automationPageSource).toContain('t("automation.chat.from_task")');
    expect(automationPageSource).toContain('t("automation.chat.from_template")');
    // 新建下拉：122 宽、无描边、内边距 12/8、项间距 8（MasterGo）
    expect(automationPageSource).toContain(
      "flex w-[122px] min-w-[122px] max-w-[122px] flex-col gap-2 overflow-hidden rounded-[4px] bg-white px-2 py-3",
    );
    expect(automationPageSource).not.toContain("w-[130px] min-w-[130px] max-w-[130px]");
    // 122 宽面板里 5 个汉字正好卡在临界值，菜单项必须禁止换行
    expect(automationPageSource).toContain("h-7 gap-1 whitespace-nowrap");
    expect(taskCardSource).toContain("h-8 gap-2 whitespace-nowrap");
  });

  test("分类页签带实时数量，卡片按 367 基准自适应网格", () => {
    expect(automationPageSource).toContain('t("automation.category_all", { count: total })');
    expect(automationPageSource).toContain('t("automation.category_enabled", { count: enabled })');
    expect(automationPageSource).toContain(
      't("automation.category_paused", { count: total - enabled })',
    );
    // 选中页签：品牌色描边 + 白底 + 品牌字；未选中透明描边（深色同样走变量）
    expect(automationPageSource).toContain(
      "border-[var(--mw-brand)] bg-white font-medium text-[var(--mw-brand)]",
    );
    // 深色选中态：深蓝底 + 品牌蓝字（不是浅灰底深字）
    expect(automationPageSource).toContain(
      "dark:bg-[var(--mw-workspace-tab-active-bg)] dark:text-[var(--mw-brand)]",
    );
    expect(automationPageSource).not.toContain("dark:text-[var(--mw-gray-10)]");
    // 以设计稿卡宽 367 为基准随宽度涨列（不再是写死的 3 列）
    expect(automationPageSource).toContain(
      "[grid-template-columns:repeat(auto-fill,minmax(min(367px,100%),1fr))]",
    );
    expect(automationPageSource).not.toContain("md:grid-cols-2 xl:grid-cols-3");
    expect(automationPageSource).toContain("<TaskCard");
  });

  test("空态：插画 + 暂无定时任务 + 试试这些常用任务 + 6 张模板卡", () => {
    expect(automationPageSource).toContain('t("automation.no_tasks")');
    expect(automationPageSource).toContain('t("automation.try_common_tasks")');
    expect(automationPageSource).toContain("<TemplateGrid onUse={onUseTemplate} />");
    expect(automationPageSource).toContain('data-testid="automation-empty"');
    // 旧空态（机器人图标 + 标题 + 副标题 + 引导文案）已按新设计删除
    expect(automationPageSource).not.toContain("AUTOMATION_INTRO_ICON");
    expect(automationPageSource).not.toContain("automation.empty_hint_prefix");
    expect(automationPageSource).not.toContain("TemplateGallery");
  });

  test("空态搜索/分类无结果时给不同文案，且复用同一套插画+说明", () => {
    expect(automationPageSource).toContain('t("automation.filter_empty_keyword")');
    expect(automationPageSource).toContain('t("automation.filter_empty_category")');
    // 搜不到结果不是虚线框，而是居中的插画 + 说明（MasterGo）
    expect(automationPageSource).toContain("function EmptyStateBlock");
    expect(automationPageSource).not.toContain("border-dashed border-[var(--mw-gray-6)] text-[14px]");
    expect(automationPageSource).toContain("<EmptyStateBlock");
  });

  test("批量态只做删除：全选 / 已选 N 项 / 删除 / 退出 + 二次确认", () => {
    expect(automationPageSource).toContain('t("automation.batch_select_all")');
    expect(automationPageSource).toContain('t("automation.batch_selected", { count: selectedCount })');
    expect(automationPageSource).toContain('t("automation.batch_delete")');
    expect(automationPageSource).toContain('t("automation.batch_exit")');
    expect(automationPageSource).toContain('t("automation.batch_confirm_title", { count: selectedJobIds.length })');
    expect(automationPageSource).toContain('t("automation.batch_confirm_desc")');
    // 三个删除确认框（批量 / 单个任务 / 单条运行记录）统一走 486×232 规格，位置沿用弹窗居中
    // （设计稿 1440×726 画布即 left 477 / top 247）。
    expect(automationPageSource.split('size="xl"').length - 1).toBe(3);
    // 高度用 min-h：任务名过长把标题挤成两行时往下长，不裁掉内容。
    expect(confirmDialogSource).toContain("min-h-[232px] w-[min(486px,calc(100%-2rem))]");
    // xl 底栏按设计稿：两枚 88×40 按钮、间距 24（设计稿 143..231 / 255..343），高度沿用 MwButton 的 40。
    expect(confirmDialogSource).toContain('xl: "min-w-[88px]"');
    expect(confirmDialogSource).toContain('xl ? "gap-6" : "gap-4"');
    // 关闭 ×：图标框 24 才画出设计稿 12×12 的可视尺寸，位置仍是距右/距顶各 30。
    expect(confirmDialogSource).toContain('<X className="size-6" strokeWidth={1.5} />');
    // xl 标题不带危险感叹号（设计稿只有纯文字），居中留白仍靠 pe-8 让出关闭钮。
    expect(confirmDialogSource).toContain('tone === "danger" && !xl ?');
    // xl 描述按设计稿：距标题 34、行距 26（两行 → 232 高，三行 → 258 高，与两张设计稿一致）。
    expect(confirmDialogSource).toContain("pt-[34px] leading-[26px]");
    // 确认按钮文案走弹窗默认「确认」；页面不再传 confirmLabel=删除（设计稿是「取消 / 确认」）。
    expect(automationPageSource).not.toContain('confirmLabel={t("common.delete")}');
    // 单个删除与批量删除复用同一套级联清理，不写第二份
    expect(automationPageSource).toContain("const cleanupJob = useCallback");
    expect(automationPageSource).toContain("await cleanupJob(pendingDeleteJob)");
    const batchSlice = automationPageSource.slice(
      automationPageSource.indexOf("const confirmBatchDelete"),
    );
    expect(batchSlice).toContain("await cleanupJob(job)");
    expect(batchSlice).toContain("setSelectedJobIds([])");
  });

  test("任务卡：367×144、圆角 8、padding 16/16/10/16、gap 8", () => {
    expect(taskCardSource).toContain("h-[144px]");
    expect(taskCardSource).toContain("rounded-lg border bg-white p-4 pb-[10px]");
    expect(taskCardSource).toContain("flex-col gap-2");
    expect(taskCardSource).toContain("flex h-6 shrink-0 items-center gap-2");
    expect(taskCardSource).toContain("<Toggle checked={activelyEnabled}");
  });

  test("任务卡：整卡点击开编辑，批量态改勾选；开关与菜单不冒泡", () => {
    expect(taskCardSource).toContain("onClick={selection ? selection.onToggle : onEdit}");
    expect(taskCardSource).toContain("onClick={(event) => event.stopPropagation()}");
    expect(taskCardSource).toContain("flex size-4 shrink-0 items-center justify-center rounded-full border");
  });

  test("任务卡：复用会话的任务带「复用会话」标签", () => {
    expect(taskCardSource).toContain('job.sessionMode === "reuse"');
    expect(taskCardSource).toContain('t("automation.card_reuse_session")');
  });

  test("任务卡「···」菜单四项 + 141 宽面板 + 删除项红色", () => {
    expect(taskCardSource).toContain('t("automation.menu_view_runs")');
    expect(taskCardSource).toContain('t("automation.menu_edit_task")');
    expect(taskCardSource).toContain('t("automation.menu_run_now")');
    expect(taskCardSource).toContain('t("automation.menu_delete_task")');
    expect(taskCardSource).toContain("w-[141px] min-w-[141px] max-w-[141px]");
    expect(taskCardSource).toContain("shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)]");
    expect(taskCardSource).toContain("DropdownMenuSeparator");
  });

  test("任务卡底部：左侧执行时间 + 右侧相对状态（过期 / 下架 / 已暂停）", () => {
    // 底部左侧改为展示排期/执行时间摘要（scheduleSummary），右侧是相对时间状态。
    expect(taskCardSource).toContain("scheduleSummary(job)");
    expect(taskCardSource).toContain("relFuture(");
    expect(taskCardSource).toContain('t("automation.card_expired")');
    expect(taskCardSource).toContain('t("automation.card_paused")');
    expect(taskCardSource).toContain('t("automation.card_pending_model")');
    // 下架标签仍在名称右侧，红色 error 面
    expect(taskCardSource).toContain('t("automation.model_off_shelf")');
    expect(taskCardSource).toContain("bg-[var(--mw-error-surface)]");
  });

  test("标题/详情溢出的悬浮提示反色：浅色深底、深色白底", () => {
    expect(taskCardSource).toContain(
      "max-w-[320px] break-all bg-[var(--mw-gray-1)] text-[var(--mw-gray-10)] dark:bg-white dark:text-[var(--mw-gray-10)]",
    );
  });

  test("模板卡：92 高、图标 40 圆角 6，网格与弹窗共用同一份卡片", () => {
    expect(templateGridSource).toContain("h-[92px]");
    expect(templateGridSource).toContain("grid size-10 shrink-0 place-items-center rounded-md");
    expect(templateGridSource).toContain("AUTOMATION_TEMPLATES");
    expect(templateGridSource).toContain("export function TemplateGrid");
    expect(templateGridSource).toContain("export function TemplatePickerDialog");
    // 列数随容器宽度自适应（与专家/技能页共用 .mw-card-grid），不再死在三列
    expect(templateGridSource).toContain("<CardGrid");
    expect(templateGridSource).not.toContain("xl:grid-cols-3");
  });

  test("模板图标：暗色换设计稿双色稿，浅色仍用 lucide", () => {
    // 六个模板各有一张暗色 SVG，浅色底座与线性图标保持不变
    expect(templateGridSource).toContain("TEMPLATE_DARK_ICONS");
    for (const asset of [
      "weekly-report.svg",
      "daily-ai-news.svg",
      "today-in-history.svg",
      "daily-todo.svg",
      "weekly-meeting-recap.svg",
      "policy-brief.svg",
    ]) {
      expect(templateGridSource).toContain(asset);
    }
    // 浅色底座在暗色下隐藏，暗色稿 40×40 铺满整块
    expect(templateGridSource).toContain('" dark:hidden"');
    expect(templateGridSource).toContain("hidden size-10 shrink-0 place-items-center dark:grid");
    expect(templateGridSource).toContain('width={40} height={40}');
  });

  test("开关是设计稿的 28×16，且全仓库只有任务卡在用", () => {
    expect(uiAtomsSource).toContain("relative inline-flex h-4 w-7 shrink-0 items-center rounded-full");
    expect(uiAtomsSource).toContain("inline-block size-3 rounded-full bg-white shadow transition-transform");
    expect(uiAtomsSource).not.toContain("size?: \"md\" | \"sm\"");
    // 过期任务开关不 disabled：点了要弹提示并进编辑（见下方「过期任务点开关」）
    expect(taskCardSource).toContain("<Toggle checked={activelyEnabled} onChange={onToggle} />");
    expect(taskCardSource).not.toContain("disabled={expired}");
  });

  test("过期任务点开关：提示已过期并进编辑，不写成开启", () => {
    const slice = automationPageSource.slice(
      automationPageSource.indexOf("const handleToggle = async"),
      automationPageSource.indexOf("await setAutomationEnabled"),
    );
    expect(slice).toContain("automationJobExpired(job, Date.now())");
    expect(slice).toContain('toast.warning(t("automation.expired_reselect"))');
    expect(slice).toContain("handleEdit(job)");
    // 过期判断先于下架判断：两类同时命中时先说「已过执行期」，它更影响用户下一步
    expect(slice.indexOf("automationJobExpired(job, Date.now())")).toBeLessThan(
      slice.indexOf("if (modelOffShelf)"),
    );
  });

  test("列表/日历切换入口仍保持隐藏，日历代码保留", () => {
    expect(automationPageSource).toContain("const SHOW_VIEW_SWITCHER = false");
    expect(automationPageSource).toContain("function CalendarView");
  });

  test("运行记录 tab 使用筛选表格，没有记录时显示空插画", () => {
    expect(automationPageSource).toContain("function RunsSection");
    expect(automationPageSource).toContain("<RunRecordsToolbar");
    expect(automationPageSource).toContain("onViewRuns={() => openTaskRuns(job.id)}");
    expect(automationPageSource).toContain('setRunJobId(jobId)');
    expect(automationPageSource).toContain('setRunStatus("all")');
    expect(automationPageSource).toContain("onClick={openAllRuns}");
    expect(automationPageSource).toContain("setRunJobId(undefined)");
    expect(automationPageSource).toContain("<RunRecordRow");
    expect(automationPageSource).toContain("recordEmptyIllustration");
    expect(automationPageSource).toContain("recordEmptyIllustrationDark");
    expect(automationPageSource).toContain("automation-record-empty-dark.svg");
    expect(automationPageSource).toContain('t("automation.no_runs")');
    expect(automationPageSource).not.toContain("automation.run_filter_empty");
    expect(automationPageSource).toContain("shouldAppendRunPage");
    expect(automationPageSource).toContain('t("automation.run_loading_more")');
    expect(automationPageSource).toContain("animate-spin");
    expect(automationPageSource).toContain("overflow-y-auto overscroll-contain");
    expect(automationPageSource).not.toContain("automation.load_more");
    expect(runTableSource).toContain("dark:border-[var(--mw-home-page)] dark:text-[#F5F7FA]");
    expect(automationPageSource).toContain("dark:border-[var(--mw-home-page)]");
    expect(runTableSource).toContain(
      "[[data-theme=dark]_&]:border-[var(--mw-dialog-field-border)] [[data-theme=dark]_&]:bg-[var(--mw-composer-inner)]",
    );
    expect(runTableSource).toContain("dark:border-[var(--mw-divider)] dark:bg-[var(--mw-composer-inner)]");
    expect(runTableSource).toContain(
      "[[data-theme=dark]_&]:!border [[data-theme=dark]_&]:!border-solid [[data-theme=dark]_&]:!border-[var(--mw-composer-inner)] [[data-theme=dark]_&]:!bg-[var(--mw-home-page)]",
    );
    expect(runTableSource).not.toContain("automation-task-menu-scroll");
    expect(cssSource).not.toContain(".automation-task-menu-scroll::-webkit-scrollbar-thumb");
    expect(runTableSource).toContain("dark:!bg-[var(--mw-tooltip-surface)]");
    expect(runTableSource).toContain("dark:!text-[#FFFFFF]");
    // 任务名与全部任务条目：截断后用侧栏同一套悬浮（下、间距 6），不套删除/补跑那套胶囊。
    expect(runTableSource).toContain("text={run.jobName}");
    expect(runTableSource).toContain("text={label}");
    expect(runTableSource).toContain('contentSide: "bottom"');
    expect(runTableSource).toContain("contentSideOffset: 6");
    expect(runTableSource).toContain("cursor-pointer rounded-[4px] px-2 py-0 text-[14px] leading-[22px]");
    expect(runTableSource).toContain("data-highlighted:**:!text-[var(--mw-brand)]");
    expect(cssSource).toContain("--mw-tooltip-surface: #525256;");
  });

  test("运行记录批量态：工具栏按钮 + 行内勾选框 + 底部操作条 + 二次确认", () => {
    // 工具栏：批量管理 ↔ 取消批量管理（带 ✕）
    expect(runTableSource).toContain('t("automation.run_batch_manage")');
    expect(runTableSource).toContain('t("automation.run_batch_cancel")');
    // 行内勾选框：运行中/排队中不可删 → 置灰，且单条补跑/删除入口在批量态隐藏
    expect(runTableSource).toContain("export function RunCheckbox");
    expect(runTableSource).toContain("disabled={!deletable}");
    expect(runTableSource).toContain("isAutomationRunDeletable(run)");
    // 全选只收集可删记录（跳过运行中）
    expect(automationPageSource).toContain("filteredRuns.filter(isAutomationRunDeletable).map(automationRunKey)");
    // 底部固定操作条：全选 / 已选中 N 项 / 删除
    expect(automationPageSource).toContain('data-testid="automation-run-batch-bar"');
    expect(automationPageSource).toContain('t("automation.run_batch_selected", { count: selectedRunKeys.length })');
    expect(automationPageSource).toContain("selectedRunKeySet.has(automationRunKey(run))");
    // 未勾选点删除先提示，不弹确认框
    expect(automationPageSource).toContain('toast.warning(t("automation.run_batch_none"))');
    expect(automationPageSource).toContain('t("automation.run_batch_confirm_title")');
    expect(automationPageSource).toContain('t("automation.run_batch_confirm_desc")');
    // 批量与单条共用同一个确认弹窗，标题与正文完全一致（设计稿 486×192）
    expect(automationPageSource).toContain("function RunDeleteConfirmDialog");
    expect(automationPageSource.split('title={t("automation.run_batch_confirm_title")}').length - 1).toBe(2);
    expect(automationPageSource).toContain('t("automation.run_delete_confirm_action")');
    expect(automationPageSource).toContain("w-[min(486px,calc(100%-2rem))] max-w-[486px]");
    expect(automationPageSource).toContain("flex justify-center gap-4");
    expect(automationPageSource).toContain("h-9 min-w-[88px]");
  });

  test("批量态按设计稿 119023：按钮 148×40、行高 50、底栏 16 内边距 + 竖分隔线", () => {
    // 取消批量管理：148×40、品牌色描边与字、✕ 10
    expect(runTableSource).toContain("w-[148px]");
    expect(runTableSource).toContain("border-[var(--mw-brand)] pl-[18px]");
    expect(runTableSource).toContain('<X className="size-2.5" />');
    // 行高 50（py-[15px] + 20 行高），表头同高 50
    expect(runTableSource).toContain("py-[15px]");
    expect(automationPageSource).toContain("grid h-[50px] shrink-0 grid-cols-4 items-center");
    // 操作列图标 12×12、间距 20
    expect(runTableSource).toContain("gap-5");
    expect(runTableSource).toContain("width={12} height={12}");
    // 底栏：上下左右 16、全选与计数之间 1px 竖线、删除 40 高
    expect(automationPageSource).toContain("px-4 py-4");
    expect(automationPageSource).toContain("h-[14px] w-px shrink-0 bg-[var(--mw-section-divider)]");
    expect(automationPageSource).toContain("h-10 min-w-[88px]");
    // 分隔线色值进变量中心：行线 #EFF3F8、操作条线 #E7EBF0
    expect(automationPageSource).toContain("border-[var(--mw-table-row-divider)]");
    expect(runTableSource).toContain("border-[var(--mw-table-row-divider)]");
    expect(cssSource).toContain("--mw-table-row-divider: #eff3f8;");
    expect(cssSource).toContain("--mw-section-divider: #e7ebf0;");
  });

  test("运行时间列展示绝对时间（年月日时分），不再用相对时间", () => {
    expect(runTableSource).toContain("formatDateTime(run.ts, { seconds: false })");
    // 相对时间的实现与文案都已删除，避免两套时间口径
    expect(runTableSource).not.toContain("relPast");
    expect(automationPageSource).not.toContain("relPast");
  });

  test("删除侧栏对话时清掉对应运行记录，不删已配置任务", () => {
    const slice = sessionRouteSource.slice(
      sessionRouteSource.indexOf("const handleDeleteSession"),
      sessionRouteSource.indexOf("const handleArchiveSession"),
    );
    const deleteSession = slice.indexOf("await endpoint.client.deleteSession");
    const runs = slice.indexOf("automationRunsForSession(runs, sessionId)");
    expect(deleteSession).toBeGreaterThan(-1);
    expect(runs).toBeGreaterThan(deleteSession);
    expect(slice).toContain("await deleteAutomationRun(accountId, run.jobId, run.ts)");
    expect(slice).toContain("unlinkAutomationJobSession(accountId, run.jobId, sessionId)");
    expect(slice.indexOf("automation-run-done")).toBeGreaterThan(slice.indexOf("await deleteAutomationRun"));
    expect(slice).not.toContain("deleteAutomationJob");
  });

  test("删除空间时同步清理该空间下的运行记录", () => {
    // 空间删成功后按 workspaceId 找记录，逐条删除；清理失败不回滚空间（best-effort）。
    expect(sessionRouteSource).toContain("automationRunsInWorkspace(runs, workspaceId)");
    expect(sessionRouteSource).toContain("await listAutomationRuns(accountId)");
    expect(sessionRouteSource).toContain("await deleteAutomationRun(accountId, run.jobId, run.ts)");
    const afterDelete = sessionRouteSource.slice(
      sessionRouteSource.indexOf("await client.deleteWorkspace(workspaceId)"),
    );
    expect(afterDelete.indexOf("automationRunsInWorkspace")).toBeGreaterThan(-1);
  });

  test("深浅色都走变量：标签与卡片底色不写死受管色值", () => {
    const darkCss = cssSource.slice(cssSource.indexOf('[data-theme="dark"]'));
    expect(darkCss).toContain("--mw-tag-bg: #2f3034;");
    // 运行记录行已改成状态图标，不再在本页画标签底；任务卡底色仍走变量：
    // 深色默认与页面同色的 #2F3034 实心卡（无描边），悬停升一档到 #3A3B3F。
    expect(automationPageSource).not.toContain("backgroundColor: s.bg");
    expect(taskCardSource).toContain("dark:bg-[var(--mw-home-page)]");
    expect(taskCardSource).toContain("dark:hover:bg-[var(--mw-settings-card-surface)]");
  });
});

describe("保留的行为：数量限额与模型下架", () => {
  test("handleToggle 启用方向先校验限额再落库", () => {
    expect(automationPageSource).toContain("if (!job.enabled) {");
    expect(automationPageSource).toContain(
      "validateAutomationTaskCountLimits(existing, { ...job, enabled: true }, Date.now())",
    );
    const validateIndex = automationPageSource.indexOf("validateAutomationTaskCountLimits(existing");
    const setEnabledIndex = automationPageSource.indexOf(
      "await setAutomationEnabled(accountId, job.id, !job.enabled)",
    );
    expect(validateIndex).toBeGreaterThan(0);
    expect(setEnabledIndex).toBeGreaterThan(validateIndex);
  });

  test("下架模型点击开关只提示并进编辑，不写成开启", () => {
    const gate = 'toast.warning(t("automation.model_off_shelf_reselect"))';
    const gateIndex = automationPageSource.indexOf(gate);
    const setEnabledIndex = automationPageSource.indexOf(
      "await setAutomationEnabled(accountId, job.id, !job.enabled)",
    );
    expect(gateIndex).toBeGreaterThan(0);
    expect(setEnabledIndex).toBeGreaterThan(gateIndex);
    const handleToggleSlice = automationPageSource.slice(
      automationPageSource.indexOf("const handleToggle = async"),
      setEnabledIndex,
    );
    expect(handleToggleSlice).toContain("if (modelOffShelf)");
    expect(handleToggleSlice).toContain("handleEdit(job)");
    expect(handleToggleSlice).toContain("return;");
    expect(handleToggleSlice.indexOf("if (modelOffShelf)")).toBeLessThan(
      handleToggleSlice.indexOf("validateAutomationTaskCountLimits"),
    );
  });

  test("下架任务自动写 enabled=false，且编辑弹窗打开时不写", () => {
    expect(automationPageSource).toContain("automationJobIdsToTurnOffForDelistedModel");
    expect(automationPageSource).toContain("setAutomationEnabled(accountId, jobId, false)");
    expect(automationPageSource).toContain("if (createOpen) return;");
    const effectSlice = automationPageSource.slice(
      automationPageSource.indexOf("const ids = automationJobIdsToTurnOffForDelistedModel"),
      automationPageSource.indexOf("const handleEdit"),
    );
    // 先重读任务快照再关闭，避免和用户编辑抢状态
    expect(effectSlice).toContain("const latest = await listAutomationJobs(accountId)");
    expect(effectSlice).toContain("automationJobIdsToTurnOffForDelistedModel(latest, availableModels)");
  });

  test("删除任务的级联顺序是 会话 → 运行历史 → 任务，不删工作空间", () => {
    const slice = automationPageSource.slice(
      automationPageSource.indexOf("const cleanupJob = useCallback"),
      automationPageSource.indexOf("const confirmDelete = async"),
    );
    const sessions = slice.indexOf("await deleteSessions(relatedSessions)");
    const runs = slice.indexOf("await deleteAutomationRunsForJob(accountId, job.id)");
    const job = slice.indexOf("await deleteAutomationJob(accountId, job.id)");
    expect(sessions).toBeGreaterThan(0);
    expect(runs).toBeGreaterThan(sessions);
    expect(job).toBeGreaterThan(runs);
    expect(slice).not.toContain("deleteWorkspace");
  });

  test("删除运行记录连带删除会话：隔离与复用一致，复用下一次执行重建会话", () => {
    const slice = automationPageSource.slice(
      automationPageSource.indexOf("const deleteRunCascade = async"),
      automationPageSource.indexOf("const confirmDeleteRun = async"),
    );
    // 不再按 sessionMode 跳过会话删除：复用会话删掉后由 runner 下一次执行自动重建。
    expect(slice).not.toContain('sessionMode === "reuse"');
    const sessions = slice.indexOf("await deleteSessions(relatedSessions)");
    const unlink = slice.indexOf("await unlinkAutomationJobSession(accountId, job.id, sessionId)");
    const run = slice.indexOf("await deleteAutomationRun(accountId, run.jobId, run.ts)");
    expect(sessions).toBeGreaterThan(-1);
    expect(unlink).toBeGreaterThan(sessions);
    expect(run).toBeGreaterThan(unlink);
  });
});
