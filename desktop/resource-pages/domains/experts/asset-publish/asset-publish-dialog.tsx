import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { readLocalSkillFile } from "@/app/lib/desktop";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import type { SkillEntry } from "../tabs-skills";
import { parseSkillMarkdown } from "../tabs-skills";
import { resolveActiveWorkspaceRoot } from "../../shared/use-workspace-root";
import {
  queryPublishConstructionTypes,
  queryPublishDomainTree,
  type PublishConstructionType,
  type PublishDomainNode,
} from "../../shared/asset-publish-api";
import { DomainSelect, type DomainSelection } from "./domain-select";
import { ScanReportUpload } from "./scan-report-upload";
import { ScopeSelect } from "./scope-select";
import { EMPTY_SCOPE_SELECTION, type ScopeSelection } from "./scope-select-model";
import { useSkillPublish } from "./use-skill-publish";

type ResourceState<T> = {
  data: T;
  loading: boolean;
  error: boolean;
};

type PublishStep = 1 | 2;

const PUBLISH_STEP_KEYS: readonly [string, string] = [
  "skills.publish_step_report",
  "skills.publish_step_scope",
];

/** 步骤条（hi-fi 982:66331）：24px 圆形 stepper + 16px 标题 + 贯穿分割线。 */
function PublishSteps({ current }: { current: PublishStep }) {
  return (
    <div className="flex items-center py-2.5 mt-3">
      {PUBLISH_STEP_KEYS.map((key, index) => {
        const label = t(key);
        const no = (index + 1) as PublishStep;
        const finished = no < current;
        const active = no === current;
        return (
          <Fragment key={label}>
            <div className="flex shrink-0 items-center gap-4">
              <span
                className={cn(
                  "flex size-6 items-center justify-center rounded-full border",
                  finished || active
                    ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]"
                    : "border-[var(--mw-gray-3)] bg-white dark:bg-dls-surface",
                )}
              >
                {finished ? (
                  <Check className="size-3.5 text-white" strokeWidth={3} />
                ) : (
                  <span
                    className={cn(
                      "text-xs leading-none",
                      active ? "font-medium text-white" : "text-[var(--mw-gray-3)]",
                    )}
                  >
                    {no}
                  </span>
                )}
              </span>
              <span
                className={cn(
                  "whitespace-nowrap text-base",
                  active
                    ? "font-medium text-[var(--mw-brand)]"
                    : finished
                      ? "text-[var(--mw-gray-1)]"
                      : "text-[var(--mw-gray-3)]",
                )}
              >
                {label}
              </span>
            </div>
            {no < PUBLISH_STEP_KEYS.length ? (
              <div
                className={cn(
                  "mx-4 h-px flex-1",
                  finished ? "bg-[var(--mw-brand)]" : "bg-[var(--mw-gray-6)]",
                )}
              />
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}

/** 必填字段行（hi-fi：红色 * + 16px 标签，标签与控件间距 8px）。 */
function PublishField({
  label,
  children,
  invalidText,
}: {
  label: string;
  children: ReactNode;
  invalidText?: string | null;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-0.5">
        <span className="text-base leading-6 text-[var(--mw-error)]">*</span>
        <span className="text-base leading-6 text-[var(--mw-gray-1)]">{label}</span>
      </div>
      {children}
      {invalidText ? <span className="text-xs text-[var(--mw-error)]">{invalidText}</span> : null}
    </div>
  );
}

/** hi-fi Select 触发器（528×34，3px 圆角，Gray6 边框，Gray4 占位）。 */
const selectTriggerClass =
  "h-[34px] w-full rounded-[3px] border-[var(--mw-gray-6)] bg-white px-2 text-sm data-placeholder:text-[var(--mw-gray-4)] hover:bg-white dark:border-dls-border dark:bg-dls-surface dark:hover:bg-dls-surface dark:text-dls-text dark:data-placeholder:text-[var(--mw-gray-4)]";

/** 发布范围单选（hi-fi 982:74760）：未选中白底 Gray5 描边；选中白底品牌蓝描边 + 蓝色圆点。 */
const radioItemClass =
  "border-[var(--mw-gray-5)] bg-white data-checked:border-[var(--mw-brand)] data-checked:bg-white [&[data-checked]_[data-slot=radio-group-indicator]>span]:bg-[var(--mw-brand)] dark:border-dls-border dark:bg-dls-surface dark:data-checked:bg-dls-surface";

/** 已安装技能发布资产中心弹窗（hi-fi 982:33150 两步向导：上传安全扫描报告 → 选择发布范围）。 */
export function AssetPublishDialog({
  skill,
  workspaceRoot,
  onClose,
  onPublished,
}: {
  skill: SkillEntry;
  /** 当前工作空间根（为空时提交/预填前再兜底解析一次）。 */
  workspaceRoot: string | null;
  onClose: () => void;
  onPublished: () => void;
}) {
  const [step, setStep] = useState<PublishStep>(1);

  // ── 预填：资产名称/摘要不设输入框（hi-fi 表单仅领域/建设主体/发布范围），
  // assetName 取「修改技能」保存的技能名称（frontmatter/列表字段兜底）；frontmatterName
  // 取 SKILL.md frontmatter name（稳定 slug）作注册 assetId；摘要/版本取 frontmatter，列表兜底；
  // versionNum 缺失/不合法由 normalizeVersionNum 在注册时兜底 1.0.0。 ──
  const prefillRef = useRef({
    assetName: skill.name,
    frontmatterName: skill.name,
    summary: skill.description ?? "",
    versionNum: "",
  });
  useEffect(() => {
    let active = true;
    void (async () => {
      const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
      if (!root) return;
      const result = await readLocalSkillFile(root, skill.id);
      const { meta } = parseSkillMarkdown(result.content);
      if (!active || !meta) return;
      prefillRef.current = {
        // assetName 优先取「修改技能」保存的技能名称（列表条目 name，registry custom 快照）；
        // 为空时按既有逻辑回落：SKILL.md frontmatter name → 列表字段。
        assetName: skill.name.trim() || meta.name?.trim() || skill.name,
        // frontmatterName = SKILL.md frontmatter name（引擎写入的稳定 slug），注册 assetId 来源。
        frontmatterName: meta.name?.trim() || skill.name,
        summary: meta.description?.trim() || (skill.description ?? ""),
        versionNum: meta.version?.trim() ?? "",
      };
    })().catch(() => undefined);
    return () => {
      active = false;
    };
  }, [skill.id, skill.name, skill.description, workspaceRoot]);

  // ── 建设主体：服务端枚举为提交值权威来源 ──
  const [construction, setConstruction] = useState<ResourceState<PublishConstructionType[]>>({
    data: [],
    loading: true,
    error: false,
  });
  const loadConstruction = useCallback(() => {
    setConstruction((current) => ({ ...current, loading: true, error: false }));
    void queryPublishConstructionTypes()
      .then((data) => setConstruction({ data, loading: false, error: false }))
      .catch(() => setConstruction((current) => ({ ...current, loading: false, error: true })));
  }, []);
  useEffect(() => void loadConstruction(), [loadConstruction]);

  // ── 领域树 ──
  const [domains, setDomains] = useState<ResourceState<PublishDomainNode[]>>({
    data: [],
    loading: true,
    error: false,
  });
  const loadDomains = useCallback(() => {
    setDomains((current) => ({ ...current, loading: true, error: false }));
    void queryPublishDomainTree()
      .then((data) => setDomains({ data, loading: false, error: false }))
      .catch(() => setDomains((current) => ({ ...current, loading: false, error: true })));
  }, []);
  useEffect(() => void loadDomains(), [loadDomains]);

  // ── 表单其余字段 ──
  const [securityReportPath, setSecurityReportPath] = useState<string | null>(null);
  const [constructionType, setConstructionType] = useState<string | null>(null);
  const [domain, setDomain] = useState<DomainSelection | null>(null);
  const [pubScope, setPubScope] = useState<"1" | "2">("1");
  const [pubScopeSelection, setPubScopeSelection] = useState<ScopeSelection>(EMPTY_SCOPE_SELECTION);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  const { stage, submitError, submit } = useSkillPublish({ workspaceRoot: workspaceRoot ?? "", skillId: skill.id });
  const submitting = stage === "submitting";

  const missingConstruction = constructionType === null;
  const missingDomain = domain === null;
  const missingScope = pubScope === "2" && pubScopeSelection.orgs.length === 0 && pubScopeSelection.users.length === 0;
  const step2Valid = !missingConstruction && !missingDomain && !missingScope;

  const handlePrimaryClick = () => {
    if (submitting) return;
    if (step === 1) {
      // 上传成功（拿到 securityReportPath）才可进入下一步。
      if (!securityReportPath) return;
      setStep(2);
      return;
    }
    setAttemptedSubmit(true);
    if (!step2Valid) return;
    void (async () => {
      const ok = await submit({
        assetName: prefillRef.current.assetName,
        frontmatterName: prefillRef.current.frontmatterName,
        summary: prefillRef.current.summary,
        versionNum: prefillRef.current.versionNum,
        securityReportPath: securityReportPath ?? "",
        constructionType: constructionType ?? "",
        domainTypeId: domain?.typeId ?? "",
        ...(domain?.typeName ? { businessTypeName: domain.typeName } : {}),
        ...(domain?.funcId ? { domainFuncId: domain.funcId } : {}),
        ...(domain?.funcName ? { businessFuncName: domain.funcName } : {}),
        pubScope,
        scopeOrgs: pubScope === "2" ? pubScopeSelection.orgs : [],
        scopeUsers: pubScope === "2" ? pubScopeSelection.users : [],
      });
      if (ok) {
        toast.success(t("skills.publish_success_toast", { name: prefillRef.current.assetName }));
        onPublished();
      }
    })();
  };

  const fieldInvalid = (missing: boolean) => attemptedSubmit && missing;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent className="max-w-[576px] gap-0 rounded-lg p-6 sm:max-w-[576px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-medium leading-7 text-[var(--mw-gray-1)]">
            {t("skills.publish_dialog_title")}
          </DialogTitle>
        </DialogHeader>

        <PublishSteps current={step} />

        {step === 1 ? (
          // hi-fi 982:72433：拖拽区在上，「安全扫描报告」标签 + 说明在下。
          <div className="mt-4 flex min-w-0 flex-col gap-2">
            <ScanReportUpload onUploaded={setSecurityReportPath} />
            <span className="text-base leading-6 text-[var(--mw-gray-1)]">{t("skills.publish_report_label")}</span>
            <span className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
              {t("skills.publish_report_hint")}
            </span>
          </div>
        ) : (
          <div className="mt-4 flex min-w-0 flex-col gap-4">
            <PublishField
              label={t("skills.publish_field_domain")}
              invalidText={fieldInvalid(missingDomain) ? t("skills.publish_select_domain") : null}
            >
              {domains.loading ? (
                <div className="flex h-[34px] items-center gap-2 rounded-[3px] border border-[var(--mw-gray-6)] px-2 text-sm text-[var(--mw-gray-3)]">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("skills.loading")}
                </div>
              ) : domains.error ? (
                <div className="flex h-[34px] items-center justify-between gap-2 rounded-[3px] border border-[var(--mw-error)]/40 px-2 text-sm">
                  <span className="truncate text-[var(--mw-gray-2)]">{t("skills.publish_load_failed")}</span>
                  <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={loadDomains}>
                    {t("assets.retry_label")}
                  </Button>
                </div>
              ) : (
                <DomainSelect
                  domains={domains.data}
                  loading={false}
                  loadError={false}
                  value={domain}
                  onChange={setDomain}
                  onRetry={loadDomains}
                  invalid={fieldInvalid(missingDomain)}
                  placeholder={t("skills.publish_select_domain")}
                />
              )}
            </PublishField>

            <PublishField
              label={t("skills.publish_field_construction")}
              invalidText={fieldInvalid(missingConstruction) ? t("skills.publish_select_construction") : null}
            >
              {construction.loading ? (
                <div className="flex h-[34px] items-center gap-2 rounded-[3px] border border-[var(--mw-gray-6)] px-2 text-sm text-[var(--mw-gray-3)]">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t("skills.loading")}
                </div>
              ) : construction.error ? (
                <div className="flex h-[34px] items-center justify-between gap-2 rounded-[3px] border border-[var(--mw-error)]/40 px-2 text-sm">
                  <span className="truncate text-[var(--mw-gray-2)]">{t("skills.publish_load_failed")}</span>
                  <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={loadConstruction}>
                    {t("assets.retry_label")}
                  </Button>
                </div>
              ) : (
                <Select
                  // null = Base UI 受控「未选中」，避免 value 从 undefined（非受控）变为受控值触发警告。
                  value={constructionType}
                  items={construction.data.map((item) => ({ value: item.key, label: item.label }))}
                  onValueChange={(value) => {
                    if (value) setConstructionType(value);
                  }}
                >
                  <SelectTrigger className={selectTriggerClass}>
                    <SelectValue placeholder={t("skills.publish_select_construction")} />
                  </SelectTrigger>
                  <SelectContent className=" bg-white before:hidden dark:bg-[var(--slate-2)] dark:text-[var(--mw-gray-1)] dark:border-[var(--mw-gray-7)]">
                    <SelectGroup>
                      {construction.data.map((item) => (
                        <SelectItem key={item.key} value={item.key}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </PublishField>

            <PublishField
              label={t("skills.publish_field_scope")}
              invalidText={fieldInvalid(missingScope) ? t("skills.publish_scope_required") : null}
            >
              <RadioGroup
                value={pubScope}
                onValueChange={(value) => setPubScope(value === "2" ? "2" : "1")}
                className="flex flex-row items-center gap-[68px]"
              >
                <label className="flex cursor-pointer items-center gap-2 text-sm leading-[22px] text-[var(--mw-gray-2)]">
                  <RadioGroupItem value="1" className={radioItemClass} />
                  {t("skills.publish_scope_public")}
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm leading-[22px] text-[var(--mw-gray-2)]">
                  <RadioGroupItem value="2" className={radioItemClass} />
                  {t("skills.publish_scope_restricted")}
                </label>
              </RadioGroup>
              {pubScope === "2" ? (
                // hi-fi 982:75458 指定范围选择：搜索 + 组织/人员树（懒加载 + 分页）+ 已选择。
                // 组织↔人员、组织↔组织均按同链（祖先-后代）互斥，兄弟组织与跨链可共存。
                <ScopeSelect
                  value={pubScopeSelection}
                  onChange={setPubScopeSelection}
                  invalid={fieldInvalid(missingScope)}
                />
              ) : null}
            </PublishField>
          </div>
        )}

        {submitError ? (
          <div className="mt-4 rounded border border-[var(--mw-error)]/40 px-3 py-2 text-sm text-[var(--mw-error)]">
            {submitError}
          </div>
        ) : null}

        {/* hi-fi footer：居中双按钮（194×40，间距 32），无分隔线。 */}
        <div className="mt-6 flex items-center justify-center gap-8">
          <Button
            variant="outline"
            className="h-10 w-[194px] rounded border-[var(--mw-gray-6)] bg-white text-sm text-[var(--mw-gray-2)] shadow-none before:shadow-none hover:bg-[var(--mw-gray-9)] dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:hover:bg-dls-canvas"
            disabled={submitting}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className="h-10 w-[194px] rounded bg-[var(--mw-brand)] text-sm text-white shadow-none before:shadow-none hover:bg-[var(--mw-brand-dark)]"
            disabled={step === 1 ? !securityReportPath : (attemptedSubmit && !step2Valid)}
            onClick={handlePrimaryClick}
          >
            {step === 1 ? (
              t("skills.publish_next")
            ) : submitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t("skills.publish_submitting")}
              </>
            ) : (
              t("skills.publish_done")
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
