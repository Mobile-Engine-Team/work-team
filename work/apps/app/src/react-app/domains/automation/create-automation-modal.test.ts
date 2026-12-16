import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  automationJobIdsToTurnOffForDelistedModel,
  automationJobModelLocallyDisabled,
  automationSelectableModelValues,
  automationSelectedModelOffShelf,
  listEnabledCustomModelValues,
  mergeAutomationAvailableModelValues,
} from "./automation-model-availability";

const modalSource = readFileSync(resolve(import.meta.dir, "./create-automation-modal.tsx"), "utf8");
const shellSource = readFileSync(resolve(import.meta.dir, "../shared/modal-shell.tsx"), "utf8");
const cssSource = readFileSync(resolve(import.meta.dir, "../../../app/index.css"), "utf8");
const chromeSource = readFileSync(resolve(import.meta.dir, "../../design-system/composer-dropdown-chrome.ts"), "utf8");
const floatingPanelSource = readFileSync(resolve(import.meta.dir, "../../design-system/composer-icons.tsx"), "utf8");
const modelSelectSource = readFileSync(resolve(import.meta.dir, "../../../components/model-select.tsx"), "utf8");
const timePickerSource = readFileSync(resolve(import.meta.dir, "../../../components/ui/time-picker.tsx"), "utf8");
const dateRangePickerSource = readFileSync(resolve(import.meta.dir, "../../../components/ui/date-range-picker.tsx"), "utf8");
const dateTimePickerSource = readFileSync(resolve(import.meta.dir, "../../../components/ui/date-time-picker.tsx"), "utf8");

describe("create automation modal matches MasterGo 888:36280", () => {
  test("dialog chrome uses the task composer and confirm-to-enable permission", () => {
    expect(shellSource).toContain("bg-[var(--mw-dialog-overlay)]");
    expect(shellSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(modalSource).toContain("Math.min(325,");
    expect(modalSource).toContain("SelectedExpertToolbarIcon");
    expect(modalSource).toContain("group-hover:flex");
    expect(modalSource).toContain("rounded-[24px] border border-transparent bg-[var(--mw-composer-shell)] p-[3px] dark:border-[color:var(--mw-divider)]");
    expect(modalSource).toContain("dark:bg-[var(--mw-composer-shell)]");
    expect(modalSource).toContain("dark:rounded-b-[21px] dark:bg-[var(--mw-composer-inner)]");
    expect(modalSource).toContain("bg-[var(--mw-dialog-cancel-bg)]");
    expect(modalSource).toContain("SkillPickerDialog");
    expect(modalSource).toContain("ModelSelect");
    expect(modalSource).toContain("ExpertPickerPanel");
    expect(modalSource).toContain("pin=\"trigger-end\"");
    expect(modalSource).toContain("createPortal");
    expect(modalSource).toContain("ComposerStatusStrip");
    expect(modalSource).toContain("PermissionPicker");
    expect(modalSource).toContain("confirmFullAccess={false}");
    expect(modalSource).toContain("automation.modal.full_access_hint");
    expect(modalSource).toContain("skills.length > 0 ? \"\" :");
    expect(modalSource).toContain("contentEditable");
    expect(modalSource).toContain("inline min-w-[1px] whitespace-pre-wrap");
    // 点选/编辑会话框才出光标；浮层 placeholder，不用 empty:before。
    expect(modalSource).toContain("focusPromptCaret");
    expect(modalSource).toContain("pointer-events-none absolute left-0 top-0");
    expect(modalSource).toContain("caret-[var(--mw-gray-1)]");
    expect(modalSource).not.toContain("empty:before:content-[attr(data-placeholder)]");
    expect(modalSource).not.toContain("autoFocus");
    expect(modalSource).toContain("mx-0.5 inline-flex");
    expect(modalSource).toContain("align-middle");
    expect(modalSource).toContain("break-words");
    expect(modalSource).not.toContain("flow-root");
    expect(modalSource).not.toContain("float-left");
    expect(modalSource).toContain("pt-4");
    expect(modalSource).toContain("overflow-visible");
    expect(modalSource).toContain("onConfigureModels={onClose}");
    expect(modalSource).toContain("flex flex-nowrap items-center gap-3 text-sm leading-5");
    expect(modalSource).toContain("w-[72px]");
    expect(modalSource).toContain("!w-[135px]");
    expect(modalSource).toContain("automation.modal.interval_schedule_invalid");
    expect(modalSource).toContain('freq === "cycle" && isJobExpired');
    expect(modalSource).toContain("toast.warning");
    expect(modalSource).not.toContain("intervalUnitOpen");
    expect(modalSource).toContain("model_select.please_select_model");
    // 下架判定以刷新后的模型目录为准，工具栏才显示「请选择模型」。
    expect(modalSource).toContain("automationSelectableModelValues");
    expect(modalSource).toContain("modelAvailableValues");
    expect(modalSource).toContain("!onceInvalid && !modelOffShelf");
    expect(modalSource).toContain("allowDayEnd");
    expect(modalSource).toContain("automation.modal.interval_start");
    expect(modalSource).toContain("intervalStartMinute");
    expect(modalSource).not.toContain("unit_minute");
    expect(modalSource).toContain("bg-[var(--mw-error-surface)] px-6 py-2");
    expect(modalSource).toContain("CircleAlert className=\"size-[18px]");
    expect(chromeSource).toContain("shadow-[0_0_10px_rgba(0,0,0,0.1)]");
    expect(floatingPanelSource).toContain("rounded-[8px]");
    expect(modelSelectSource).toContain("model_select.configure_custom_model");
    expect(modelSelectSource).toContain("shrink-0 px-5 pb-2.5");
    expect(modelSelectSource).toContain("mt-3 flex items-center gap-1.5");
    expect(modelSelectSource).toContain("w-[310px]");
    expect(modelSelectSource).toContain("openSettings(\"models\")");
    // 底部入口受 customModelEntryEnabled 门禁；停用自定义模型时 runtime 再滤 disabled provider。
    expect(modelSelectSource).toContain("customModelEntryEnabled");
    expect(modelSelectSource).toContain("disabledCustomProviderIds");
    expect(modalSource).not.toContain("shadow-none");
    expect(modalSource).not.toContain("h-[681px]");
    expect(modalSource).toContain("prefill?.fullAccess ?? true");
    expect(modalSource).not.toContain("automation.modal.workspace_auto");
    expect(modalSource).not.toContain("permissionMode={fullAccess ? \"full\" : \"default\"}");
    expect(modalSource).toContain("bg-[#CFE8FF]");
  });

  test("dark tokens paint 581:50302 fills", () => {
    expect(cssSource).toContain("--mw-dialog-overlay: rgb(0 0 0 / 55%);");
    expect(cssSource).toContain("--mw-dialog-field-bg: transparent;");
    expect(cssSource).toContain("--mw-dialog-field-border: #444548;");
    expect(cssSource).toContain("--mw-dialog-chip-bg: var(--mw-composer-inner);");
    expect(cssSource).toContain("--mw-dialog-cancel-bg: var(--mw-settings-card-surface);");
    expect(cssSource).toContain("--mw-dialog-submit-disabled-bg: var(--mw-workspace-tab-active-bg);");
    expect(cssSource).toContain("--mw-dialog-submit-disabled-fg: #5b5c60;");
    expect(cssSource).toContain("--mw-dropdown-surface: #444548;");
    expect(modalSource).toContain("text-[var(--mw-brand)] dark:bg-transparent");
    expect(modalSource).not.toContain("dark:bg-[var(--mw-brand-bg)]");
    expect(timePickerSource).toContain("bg-[var(--mw-dropdown-surface)]");
    expect(dateRangePickerSource).toContain("flex bg-[var(--mw-dropdown-surface)]");
    expect(dateTimePickerSource).toContain("flex h-[276px] bg-[var(--mw-dropdown-surface)]");
    expect(dateTimePickerSource).toContain("font-medium text-[var(--mw-gray-1)]");
  });
});

describe("automation selected model off shelf", () => {
  test("已选模型不在目录里才提示重新选择", () => {
    expect(automationSelectedModelOffShelf({
      model: "provider/gone",
      modelsReady: true,
      availableValues: ["provider/kept"],
    })).toBe(true);
    expect(automationSelectedModelOffShelf({
      model: "provider/kept",
      modelsReady: true,
      availableValues: ["provider/kept"],
    })).toBe(false);
    expect(automationSelectedModelOffShelf({
      model: "",
      modelsReady: true,
      availableValues: [],
    })).toBe(false);
    // 自动兜底不是具体模型：即使目录里没有它的 value 也不判下架。
    expect(automationSelectedModelOffShelf({
      model: "mw-auto/auto",
      modelsReady: true,
      availableValues: [],
    })).toBe(false);
    expect(automationSelectedModelOffShelf({
      model: "provider/gone",
      modelsReady: false,
      availableValues: [],
    })).toBe(false);
  });

  test("合并本地已启用自定义模型，避免引擎未跟上时误判下架", () => {
    const enabled = listEnabledCustomModelValues([
      {
        id: "custom-ds",
        modelId: "deepseek-v4-flash",
        builtin: false,
        enabled: true,
        baseUrl: "https://api.example.com/v1",
      },
      {
        id: "custom-off",
        modelId: "gone",
        builtin: false,
        enabled: false,
        baseUrl: "https://api.example.com/v1",
      },
    ]);
    expect(enabled).toEqual(["custom-ds/deepseek-v4-flash"]);
    const available = mergeAutomationAvailableModelValues({
      providerValues: ["moma/jiutian"],
      enabledCustomValues: enabled,
    });
    expect(automationSelectedModelOffShelf({
      model: "custom-ds/deepseek-v4-flash",
      modelsReady: true,
      availableValues: available,
    })).toBe(false);
    expect(automationSelectedModelOffShelf({
      model: "custom-off/gone",
      modelsReady: true,
      availableValues: available,
    })).toBe(true);
  });

  test("云端目录已去掉的官方模型视为下架，本地启用的自定义模型仍可选", () => {
    const available = automationSelectableModelValues([
      {
        id: "moma-kept",
        modelId: "kept",
        builtin: true,
        enabled: true,
        baseUrl: "https://gateway.example",
      },
      {
        id: "custom-ds",
        modelId: "deepseek-v4-flash",
        builtin: false,
        enabled: true,
        baseUrl: "https://api.example.com/v1",
      },
      {
        id: "custom-off",
        modelId: "gone",
        builtin: false,
        enabled: false,
        baseUrl: "https://api.example.com/v1",
      },
    ]);
    expect(available).toEqual(["moma-kept/kept", "custom-ds/deepseek-v4-flash"]);
    expect(automationSelectedModelOffShelf({
      model: "moma-ceshi/ceshi",
      modelsReady: true,
      availableValues: available,
    })).toBe(true);
    expect(automationSelectedModelOffShelf({
      model: "moma-kept/kept",
      modelsReady: true,
      availableValues: available,
    })).toBe(false);
  });

  test("已下架且仍启用的任务按从开到关关闭，已关闭、自动和目录未就绪不关", () => {
    const available = ["moma-kept/kept"];
    const jobs = [
      { id: "off", enabled: true, model: "moma-ceshi/ceshi" },
      { id: "on", enabled: true, model: "moma-kept/kept" },
      { id: "already", enabled: false, model: "moma-ceshi/ceshi" },
      { id: "auto", enabled: true, model: "" },
    ];
    expect(automationJobIdsToTurnOffForDelistedModel(jobs, available)).toEqual(["off"]);
    expect(automationJobIdsToTurnOffForDelistedModel(jobs, null)).toEqual([]);
  });
});

describe("automationJobModelLocallyDisabled", () => {
  test("仅本地已停用的自定义 provider 视为调度应跳过", () => {
    const disabled = new Set(["custom-off"]);
    expect(automationJobModelLocallyDisabled("custom-off/gone", disabled)).toBe(true);
    expect(automationJobModelLocallyDisabled("custom-ds/deepseek-v4-flash", disabled)).toBe(false);
    expect(automationJobModelLocallyDisabled("moma/jiutian", disabled)).toBe(false);
    expect(automationJobModelLocallyDisabled("", disabled)).toBe(false);
  });
});

describe("create automation modal 专家浮层与 catalog-view 当前 API 同步", () => {
  test("用最近召唤构建函数，不再引用已删除的分组构建函数", () => {
    // 专家浮层改成「合并最近召唤」后 buildExpertPickerGroups 已删除；自动化弹窗
    // 曾残留旧调用，vite build 直接报 “not exported”。
    expect(modalSource).toContain("buildExpertPickerRecent");
    expect(modalSource).not.toContain("buildExpertPickerGroups");
    // 浮层底部「召唤个人专家 / 召唤其他专家」在自动化弹窗里不展示（点了会跳走、离开任务编辑），
    // 由面板的 showSummonLinks={false} 关掉，因此弹窗不再传这两个回调。
    expect(modalSource).toContain("showSummonLinks={false}");
    expect(modalSource).not.toContain("onSummonPersonal");
  });

  test("召唤个人/其他专家先暂存草稿再跳转，选完回自动化而不是新建任务", () => {
    expect(modalSource).toContain("stageAutomationExpertPick");
    expect(modalSource).toContain("leaveToPickExpert(\"/experts/my\")");
    expect(modalSource).toContain("leaveToPickExpert(\"/experts/experts\")");
    // 不得再无交接地直接关弹窗跳专家页（会丢草稿、召唤后进新建任务）。
    expect(modalSource).not.toContain('onClose();\n                    navigate("/experts/my")');
  });

  test("最近召唤独立于新建任务，并合并本机已组装数智员工（含手动创建）", () => {
    expect(modalSource).toContain("getAutomationRecentExperts");
    expect(modalSource).toContain("pushAutomationRecentExpert");
    expect(modalSource).not.toContain("getRecentExperts");
    expect(modalSource).not.toContain("pushRecentExpert");
    expect(modalSource).toContain("getInstalledDigitalEmployees");
    expect(modalSource).toContain("installedStaff");
    expect(modalSource).toContain("expertSummonKindFromPreset");
    expect(modalSource).toContain('preset.kind === "staff"');
    expect(modalSource).not.toContain("installedStaff: []");
    expect(modalSource).toContain("markDigitalEmployeeSummoned(enriched.assetId ?? enriched.agentId)");
  });
});

describe("create automation modal enforces task count limits (JZA-MW-2026.01.10)", () => {
  test("handleSave validates limits before saving and toasts without closing", () => {
    expect(modalSource).toContain("validateAutomationTaskCountLimits(existingJobs, job, Date.now())");
    expect(modalSource).toContain("automation.modal.limit_active_count");
    expect(modalSource).toContain("automation.modal.limit_timepoint_count");
    // 超限 return 必须发生在 saveAutomationJob 之前：截取提交函数片段校验顺序。
    const saveIndex = modalSource.indexOf("await saveAutomationJob(accountId, job)");
    const validateIndex = modalSource.indexOf("validateAutomationTaskCountLimits(existingJobs");
    expect(saveIndex).toBeGreaterThan(0);
    expect(validateIndex).toBeGreaterThan(0);
    expect(validateIndex).toBeLessThan(saveIndex);
  });
});

describe("执行时间多选面板不被弹窗 overflow 裁切", () => {
  test("每月几号/每周多选经 ScheduleMultiSelectPanel portal 到 body", () => {
    expect(modalSource).toContain("function ScheduleMultiSelectPanel");
    expect(modalSource).toContain("document.body");
    // 每月 = 1–31 日，不是月份；列表经 portal，固定高度内滚动，避免 overflow-auto 裁切。
    expect(modalSource).toContain("function MonthDayMultiSelect");
    expect(modalSource).toContain("MONTH_DAY_OPTIONS");
    expect(modalSource).toContain("MONTH_DAY_PANEL_HEIGHT_PX = 370");
    expect(modalSource).toContain("fixedHeightPx={MONTH_DAY_PANEL_HEIGHT_PX}");
    expect(modalSource).not.toContain("function MonthMultiSelect");
    expect(modalSource).toContain('return `${m} ${h} ${monthDays.length');
    expect(modalSource).not.toContain("automation.modal.month_select");
    const monthFn = modalSource.indexOf("function MonthDayMultiSelect");
    const weekdayFn = modalSource.indexOf("function WeekdayMultiSelect");
    const nextFnAfterMonth = modalSource.indexOf("\nfunction ", monthFn + 1);
    const nextFnAfterWeekday = modalSource.indexOf("\nfunction ", weekdayFn + 1);
    expect(monthFn).toBeGreaterThan(0);
    expect(weekdayFn).toBeGreaterThan(0);
    const monthBody = modalSource.slice(monthFn, nextFnAfterMonth > 0 ? nextFnAfterMonth : undefined);
    const weekdayBody = modalSource.slice(weekdayFn, nextFnAfterWeekday > 0 ? nextFnAfterWeekday : undefined);
    expect(monthBody).toContain("ScheduleMultiSelectPanel");
    expect(weekdayBody).toContain("ScheduleMultiSelectPanel");
    expect(monthBody).not.toContain("absolute bottom-full");
    expect(weekdayBody).not.toContain("absolute bottom-full");
  });

  test("深色选中/hover 对齐会话框下拉行 token，不用浅色品牌蓝底", () => {
    const checkFn = modalSource.indexOf("function ScheduleCheckOption");
    const nextFn = modalSource.indexOf("\nfunction ", checkFn + 1);
    const body = modalSource.slice(checkFn, nextFn > 0 ? nextFn : undefined);
    expect(body).toContain("dark:bg-[var(--mw-dropdown-row-selected)]");
    expect(body).toContain("dark:hover:bg-[var(--mw-dropdown-row-hover)]");
    expect(body).toContain("dark:text-[var(--mw-gray-1)]");
    expect(body).toContain("bg-[#E5F3FF]");
    // 空勾选框描边不能跟面板同色，否则深色下「消失」。
    expect(body).toContain("dark:border-[var(--mw-dropdown-field-border)]");
    expect(modalSource).toContain("SCHEDULE_MULTI_PANEL_CLASS");
    expect(modalSource).toContain("dark:bg-[var(--mw-dropdown-surface)]");
  });

  test("周期下拉（每日/每周/每月）深色面板与行态同源", () => {
    const itemFn = modalSource.indexOf("function DropdownItem");
    const nextFn = modalSource.indexOf("\nfunction ", itemFn + 1);
    const body = modalSource.slice(itemFn, nextFn > 0 ? nextFn : undefined);
    expect(body).toContain("dark:bg-[var(--mw-dropdown-row-selected)]");
    expect(body).toContain("dark:hover:bg-[var(--mw-dropdown-row-hover)]");
    expect(modalSource).toContain(
      "dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]",
    );
  });

  test("提交有同步重入保护，且新建 id 复用缓存（连点不会建出两条）", () => {
    // savingRef 是同步守卫：state 更新异步，挡不住同一帧里的第二次点击。
    expect(modalSource).toContain("const savingRef = useRef(false)");
    expect(modalSource).toContain("if (savingRef.current) return");
    expect(modalSource).toContain("pendingJobIdRef");
    expect(modalSource).toContain("resolveAutomationJobId({");
    // 保存期间按钮必须禁用，避免用户以为没响应而再点一次。
    expect(modalSource).toContain("disabled={!canSubmit || saving}");
  });
});
