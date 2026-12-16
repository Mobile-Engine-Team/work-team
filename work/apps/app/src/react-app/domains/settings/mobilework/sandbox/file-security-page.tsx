/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Copy, Eye, FileText, Folder, Lock, Pencil, Plus, Server, Trash2, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import type { SandboxPolicy, SandboxPolicyInput } from "@/app/lib/engine-sandbox";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { getDesktopHomeDir } from "@/app/lib/desktop";
import { MwButton, MwInput, MW_DARK_BRAND_BUTTON } from "../kit";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";
import { SandboxSubPageHeader } from "./sub-page-header";
import {
  SANDBOX_POLICY_PAGE_SIZE,
  SANDBOX_POLICY_USER_LIMIT,
  checkSandboxPath,
  countSandboxUserEntries,
  findSandboxDuplicatePair,
  findSandboxNestedPair,
  isSandboxUserEntry,
  toBlacklistDispositionDraft,
  toBlacklistDispositionInput,
  toSandboxPolicyInput,
  type SandboxBlacklistDispositionDraft,
  type SandboxBlacklistDispositionOption,
  type SandboxListKind,
  type SandboxPathEntry,
  type SandboxPathViolation,
  type SandboxPlatform,
} from "./rules";

/** 分隔符写错的提示按平台分两句（改用哪种写法），单独处理，不进这张表。 */
const VIOLATION_KEYS = {
  empty: `${KEY}.err.empty`,
  format: `${KEY}.err.format`,
  pattern: `${KEY}.err.pattern`,
  duplicate: `${KEY}.err.duplicate`,
  nested_inside: `${KEY}.err.nested_inside`,
  nested_contains: `${KEY}.err.nested_contains`,
} as const satisfies Record<Exclude<SandboxPathViolation, "separator">, string>;

const LIST_NAME_KEYS = {
  blacklist: `${KEY}.list.blacklist`,
  whitelist: `${KEY}.list.whitelist`,
} as const satisfies Record<SandboxListKind, string>;

function listName(kind: SandboxListKind): string {
  return t(LIST_NAME_KEYS[kind]);
}

/** 提示里只放短路径，避免超长路径把弹窗/浮层撑出边框；完整路径仍在名单列表里。 */
function pathForNotice(value: string): string {
  const limit = 40;
  if (value.length <= limit) return value;
  const head = Math.ceil((limit - 1) / 2);
  const tail = Math.floor((limit - 1) / 2);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function badgeKey(entry: SandboxPathEntry) {
  const source = entry.source ?? "server";
  if (source === "user") return `${KEY}.badge.user`;
  if (source === "server") return `${KEY}.badge.server`;
  return `${KEY}.badge.builtin`;
}

/** 来源标签（高保 349:17657）：Gray8 胶囊 + 16 图标 + 12px 文字，贴行右端。 */
function EntryBadge(props: { entry: SandboxPathEntry }) {
  const source = props.entry.source ?? "server";
  const Icon = source === "user" ? FileText : source === "server" ? Server : Lock;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-[var(--mw-gray-8)] px-2 py-[3px] text-[12px] leading-[18px] text-[var(--mw-gray-3)]">
      <Icon className="size-4" aria-hidden />
      {t(badgeKey(props.entry))}
    </span>
  );
}

type Draft = {
  blacklist: SandboxPathEntry[];
  whitelist: SandboxPathEntry[];
  /** 旧引擎没有四键处置时为 null；此时页面不展示策略卡，保存也不携带该字段。 */
  dispositions: SandboxBlacklistDispositionDraft | null;
};

function toDraft(policy: SandboxPolicy): Draft {
  return {
    blacklist: policy.blacklist.map((entry) => ({ ...entry })),
    whitelist: policy.whitelist.map((entry) => ({ ...entry })),
    dispositions: toBlacklistDispositionDraft(policy.blacklistDispositions),
  };
}

/**
 * 设置页内的文件安全子页（PRD 4.2）：保留设置左栏，内容区为返回 + 黑白名单切换、
 * 条目增删改、统一校验、每页 20 条。按高保 74:025587 取消底部保存/取消，改为即改即存。
 */
export function FileSecurityPage(props: {
  policy: SandboxPolicy | null;
  onSave: (input: SandboxPolicyInput) => Promise<boolean>;
  onBack: () => void;
}) {
  const [tab, setTab] = useState<SandboxListKind>("blacklist");
  const [draft, setDraft] = useState<Draft | null>(() => (props.policy ? toDraft(props.policy) : null));
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{ index: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  // 录入写法与比较口径都按沙箱所在系统：Windows 只收反斜杠、忽略大小写；其余按 Linux 处理。
  const platform: SandboxPlatform = props.policy?.os === "WINDOWS" ? "windows" : "posix";
  // 内置/服务端条目用 ~ 或 %USERPROFILE% 表示主目录；取系统主目录用于嵌套比较。
  const [homeDir, setHomeDir] = useState("");
  useEffect(() => {
    let cancelled = false;
    void getDesktopHomeDir()
      .then((home) => {
        if (!cancelled) setHomeDir(home);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const list = draft ? draft[tab] : [];
  const pageCount = Math.max(1, Math.ceil(list.length / SANDBOX_POLICY_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageEntries = list.slice(
    safePage * SANDBOX_POLICY_PAGE_SIZE,
    (safePage + 1) * SANDBOX_POLICY_PAGE_SIZE,
  );
  const otherList = draft ? draft[tab === "blacklist" ? "whitelist" : "blacklist"] : [];

  /**
   * 即改即存：先乐观更新草稿，保存失败回滚。列表与四键处置共用同一份整页策略载荷；
   * saving 期间禁用交互，避免连续改动互相覆盖。
   */
  const persistDraft = async (next: Draft) => {
    if (!props.policy) return;
    const previous = draft;
    const dispositions = next.dispositions ? toBlacklistDispositionInput(next.dispositions) : undefined;
    if (dispositions === null) {
      toast.error(t(`${KEY}.disposition.unknown_save`));
      return;
    }
    setDraft(next);
    setSaving(true);
    try {
      const saved = await props.onSave({
        ...toSandboxPolicyInput(props.policy, dispositions),
        blacklist: next.blacklist.map((entry) => ({ path: entry.path, source: entry.source })),
        whitelist: next.whitelist.map((entry) => ({ path: entry.path, source: entry.source })),
      });
      if (!saved) setDraft(previous);
    } finally {
      setSaving(false);
    }
  };

  /** 录入/编辑的整页冲突兜底：与保存前扫描同一口径，命中时不落任何改动。 */
  const conflictFor = (next: Draft): { title: string; description: ReactNode } | null => {
    const lists = { blacklist: next.blacklist, whitelist: next.whitelist, homeDir, platform };
    const duplicated = findSandboxDuplicatePair(lists);
    if (duplicated) {
      return {
        title: t(`${KEY}.err.duplicate_save_title`),
        description: (
          <span className="break-all">
            {t(`${KEY}.err.duplicate_save`, {
              firstList: listName(duplicated.firstList),
              first: pathForNotice(duplicated.first.path),
              secondList: listName(duplicated.secondList),
              second: pathForNotice(duplicated.second.path),
            })}
          </span>
        ),
      };
    }
    const nested = findSandboxNestedPair(lists);
    if (!nested) return null;
    return {
      title: t(`${KEY}.err.nested_save_title`),
      description: (
        <span className="break-all">
          {t(`${KEY}.err.nested_save`, {
            firstList: listName(nested.firstList),
            first: pathForNotice(nested.first.path),
            secondList: listName(nested.secondList),
            second: pathForNotice(nested.second.path),
          })}
        </span>
      ),
    };
  };

  const applyList = (nextList: SandboxPathEntry[]) => {
    if (!draft) return;
    const next = { ...draft, [tab]: nextList };
    const conflict = conflictFor(next);
    if (conflict) {
      toast.error(conflict.title, { description: conflict.description });
      return;
    }
    void persistDraft(next);
  };

  const applyDispositions = (next: SandboxBlacklistDispositionDraft) => {
    if (!draft) return;
    void persistDraft({ ...draft, dispositions: next });
  };

  const requestAdd = () => {
    if (saving) return;
    if (countSandboxUserEntries(list) >= SANDBOX_POLICY_USER_LIMIT) {
      toast.error(t(tab === "blacklist" ? `${KEY}.list.limit_blacklist` : `${KEY}.list.limit_whitelist`));
      return;
    }
    setEditing({ index: null });
  };

  const confirmEntry = (path: string) => {
    if (editing === null) return;
    if (editing.index === null) {
      // 新增追加到列表末尾；跳到该条所在页，避免 20 条以上时用户看不到新增结果。
      setPage(Math.floor(list.length / SANDBOX_POLICY_PAGE_SIZE));
      applyList([...list, { path, source: "user" }]);
    } else {
      applyList(list.map((entry, index) => (index === editing.index ? { path, source: "user" } : entry)));
    }
    setEditing(null);
  };

  const editingEntry = editing !== null && editing.index !== null ? list[editing.index] : undefined;
  const sameListForEditing =
    editing !== null && editing.index !== null ? list.filter((_, index) => index !== editing.index) : list;

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      <SandboxSubPageHeader
        title={t(`${KEY}.file_security.title`)}
        onBack={props.onBack}
        right={
          <div className="flex h-9 w-fit items-center rounded-full bg-[var(--mw-gray-8)] px-1.5 py-1">
            {(["blacklist", "whitelist"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={tab === kind}
                onClick={() => {
                  setTab(kind);
                  setPage(0);
                  setEditing(null);
                }}
                className={cn(
                  "h-7 rounded-full px-4 text-[14px] leading-[22px]",
                  tab === kind
                    ? "bg-white text-[var(--mw-gray-2)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-white"
                    : "text-[var(--mw-gray-3)]",
                )}
              >
                {t(kind === "blacklist" ? `${KEY}.tab.blacklist` : `${KEY}.tab.whitelist`)}
              </button>
            ))}
          </div>
        }
      />

      <div className="flex flex-col gap-4">
        {tab === "blacklist" ? (
          draft?.dispositions ? (
            <BlacklistDispositionCard
              draft={draft.dispositions}
              disabled={saving}
              onChange={applyDispositions}
            />
          ) : (
            <p className="rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-4 py-3 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
              {t(`${KEY}.disposition.unsupported`)}
            </p>
          )
        ) : null}

        <div className="flex flex-col gap-4">
          {/* 新增与提示语同行右端（高保 74:025587）：白底蓝描边 32 高按钮。 */}
          <div className="flex items-center justify-between gap-4">
            <span className="min-w-0 flex-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
              {t(tab === "blacklist" ? `${KEY}.hint.blacklist` : `${KEY}.hint.whitelist`)}
            </span>
            <MwButton
              variant="secondary"
              size="sm"
              disabled={draft === null || saving}
              className={cn(
                "gap-2 border-[var(--mw-brand)] px-3 text-[16px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]",
                MW_DARK_BRAND_BUTTON,
              )}
              onClick={requestAdd}
            >
              <Plus className="size-2" />
              {t(`${KEY}.action.add`)}
            </MwButton>
          </div>

          {/* 滚动条贴列表右边框：滚动容器不再被外层内边距内缩，内边距挪到容器自身（内容排布与高保一致）。 */}
          <div className="overflow-hidden rounded-[10px] border border-[var(--mw-gray-7)]">
            <div className="max-h-[232px] min-h-[152px] overflow-y-auto p-4">
              {pageEntries.length === 0 ? (
                <span className="block py-6 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
                  {t(`${KEY}.list.empty`)}
                </span>
              ) : (
                pageEntries.map((entry, index) => {
                  const absoluteIndex = safePage * SANDBOX_POLICY_PAGE_SIZE + index;
                  return (
                    <div
                      key={`${entry.path}:${absoluteIndex}`}
                      className="flex items-center justify-between gap-4 border-b border-[var(--mw-gray-7)] py-4 last:border-b-0"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Folder className="size-5 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
                        <span className="break-all text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                          {entry.path}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-4">
                        <EntryBadge entry={entry} />
                        {isSandboxUserEntry(entry) ? (
                          <span className="flex shrink-0 items-center gap-4 text-[14px] leading-[22px]">
                            <button
                              type="button"
                              disabled={saving}
                              className="text-[var(--mw-brand)] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                              onClick={() => setEditing({ index: absoluteIndex })}
                            >
                              {t(`${KEY}.action.edit`)}
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              className="text-[var(--mw-error)] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                              onClick={() => applyList(list.filter((_, i) => i !== absoluteIndex))}
                            >
                              {t(`${KEY}.action.remove`)}
                            </button>
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {pageCount > 1 ? (
          <div className="flex items-center justify-end gap-3">
            <MwButton variant="secondary" size="sm" disabled={saving || safePage === 0} onClick={() => setPage(safePage - 1)}>
              {t(`${KEY}.pager.prev`)}
            </MwButton>
            <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
              {t(`${KEY}.pager.info`, { page: safePage + 1, total: pageCount })}
            </span>
            <MwButton
              variant="secondary"
              size="sm"
              disabled={saving || safePage >= pageCount - 1}
              onClick={() => setPage(safePage + 1)}
            >
              {t(`${KEY}.pager.next`)}
            </MwButton>
          </div>
        ) : null}
      </div>

      <EntryDialog
        open={editing !== null}
        kind={tab}
        editing={editing !== null && editing.index !== null}
        initialValue={editingEntry?.path ?? ""}
        sameList={sameListForEditing}
        otherList={otherList}
        homeDir={homeDir}
        platform={platform}
        onCancel={() => setEditing(null)}
        onConfirm={confirmEntry}
      />
    </div>
  );
}

const DISPOSITION_DOT_CLASS: Record<SandboxBlacklistDispositionOption, string> = {
  allow: "bg-[var(--mw-audit-action-allowed)]",
  ask: "bg-[var(--mw-audit-risk-medium)]",
  deny: "bg-[var(--mw-audit-action-blocked)]",
  unknown: "bg-[var(--mw-gray-4)]",
};

/** 高保 74:025587 的复合下拉：图标 + 操作名（可带浅色后缀）+ 状态圆点 + 状态 + chevron。 */
function DispositionSelect(props: {
  label: string;
  suffix?: string;
  ariaLabel: string;
  title?: string;
  icon: typeof Eye;
  value: SandboxBlacklistDispositionOption;
  disabled: boolean;
  onChange: (next: SandboxBlacklistDispositionOption) => void;
}) {
  const Icon = props.icon;
  const options = [
    ...(props.value === "unknown"
      ? [{ value: "unknown", label: t(`${KEY}.disposition.unknown`) }]
      : []),
    { value: "allow", label: t(`${KEY}.disposition.allow`) },
    { value: "ask", label: t(`${KEY}.disposition.ask`) },
    { value: "deny", label: t(`${KEY}.disposition.deny`) },
  ];
  return (
    <div className="min-w-0">
      <Select
        value={props.value}
        onValueChange={(value) => {
          if (value !== "allow" && value !== "ask" && value !== "deny" && value !== "unknown") return;
          props.onChange(value);
        }}
      >
        <SelectTrigger
          aria-label={props.ariaLabel}
          title={props.title}
          size="sm"
          showIndicator={false}
          disabled={props.disabled}
          className="h-8 w-full min-w-0 gap-0 rounded-[6px] border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-1.5 py-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)] hover:border-[var(--mw-gray-6)] focus-visible:border-[var(--mw-gray-6)] focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[var(--mw-gray-6)] dark:bg-[var(--mw-surface)] dark:text-[var(--mw-gray-2)]"
        >
          {/* 高保 74:025587：图标与操作名间距 3、操作名到圆点 6、圆点到状态 3，chevron 贴右；按这份间距排列，读取/写入/删除与「其他」在内容宽内都不被截断。 */}
          <Icon className="me-[3px] size-3 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
          <span className="me-1.5 min-w-0 truncate text-[var(--mw-gray-3)]">
            {props.label}
            {props.suffix ? <span className="text-[var(--mw-gray-4)]">{props.suffix}</span> : null}
          </span>
          <span aria-hidden className={cn("me-[3px] size-1.5 shrink-0 rounded-full", DISPOSITION_DOT_CLASS[props.value])} />
          <span className="shrink-0 text-[var(--mw-gray-2)]">{t(`${KEY}.disposition.${props.value}`)}</span>
          <ChevronDown className="ml-auto size-4 shrink-0 text-[var(--mw-gray-4)]" aria-hidden />
        </SelectTrigger>
        <SelectContent
          side="bottom"
          sideOffset={4}
          align="start"
          className="min-w-(--anchor-width) rounded-[4px] border border-[var(--mw-gray-9)] bg-[var(--mw-surface)] py-0 text-[var(--mw-gray-2)] shadow-[var(--mw-select-popup-shadow)] ring-0 before:hidden dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-white"
        >
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              className="h-9 gap-2 rounded-none px-3 py-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)] data-selected:bg-[var(--mw-gray-9)] dark:text-white dark:focus:bg-[var(--mw-settings-nav-active)] dark:data-highlighted:bg-[var(--mw-settings-nav-active)] dark:data-selected:bg-[var(--mw-settings-nav-active)]"
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function BlacklistDispositionCard(props: {
  draft: SandboxBlacklistDispositionDraft;
  disabled: boolean;
  onChange: (next: SandboxBlacklistDispositionDraft) => void;
}) {
  const fields = [
    { key: "read", labelKey: `${KEY}.disposition.read`, icon: Eye },
    { key: "write", labelKey: `${KEY}.disposition.write`, icon: Pencil },
    { key: "delete", labelKey: `${KEY}.disposition.delete`, icon: Trash2 },
    {
      key: "other",
      labelKey: `${KEY}.disposition.other_short`,
      suffixKey: `${KEY}.disposition.other_suffix`,
      icon: Copy,
    },
  ] as const;
  return (
    <div className="flex flex-col gap-4 rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-4">
      <div className="flex flex-col gap-1">
        <span className="text-[16px] font-semibold leading-6 text-[var(--mw-gray-1)]">
          {t(`${KEY}.disposition.title`)}
        </span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {t(`${KEY}.disposition.desc`)}
        </span>
      </div>
      {/* 高保 74:025587：前三个下拉 114 宽，第四个「其他(剪切、复制等)」占剩余宽度；列宽按比例收缩。 */}
      <div className="grid grid-cols-[minmax(0,1.05fr)_minmax(0,1.05fr)_minmax(0,1.05fr)_minmax(0,1.91fr)] gap-2">
        {fields.map((field) => {
          const label = t(field.labelKey);
          const suffix = "suffixKey" in field ? t(field.suffixKey) : undefined;
          return (
            <DispositionSelect
              key={field.key}
              label={label}
              suffix={suffix}
              ariaLabel={`${label}${suffix ?? ""}`}
              title={`${label}${suffix ?? ""}`}
              icon={field.icon}
              value={props.draft[field.key]}
              disabled={props.disabled}
              onChange={(value) => props.onChange({ ...props.draft, [field.key]: value })}
            />
          );
        })}
      </div>
    </div>
  );
}

function EntryDialog(props: {
  open: boolean;
  kind: SandboxListKind;
  editing: boolean;
  initialValue: string;
  sameList: SandboxPathEntry[];
  otherList: SandboxPathEntry[];
  homeDir: string;
  platform: SandboxPlatform;
  onCancel: () => void;
  onConfirm: (path: string) => void;
}) {
  const [value, setValue] = useState(props.initialValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setValue(props.initialValue);
    setError(null);
  }, [props.open, props.initialValue]);

  const title = props.editing
    ? t(props.kind === "blacklist" ? `${KEY}.entry.edit_blacklist` : `${KEY}.entry.edit_whitelist`)
    : t(props.kind === "blacklist" ? `${KEY}.entry.add_blacklist` : `${KEY}.entry.add_whitelist`);

  const confirm = () => {
    const check = checkSandboxPath(value, {
      sameList: props.sameList,
      otherList: props.otherList,
      kind: props.kind,
      homeDir: props.homeDir,
      platform: props.platform,
    });
    if (!check.ok) {
      if (check.violation === "separator") {
        setError(t(props.platform === "windows" ? `${KEY}.err.separator_windows` : `${KEY}.err.separator_posix`));
        return;
      }
      const key = VIOLATION_KEYS[check.violation];
      if (check.violation === "duplicate") {
        setError(t(key, { list: listName(check.conflictList) }));
      } else if (check.violation === "nested_inside" || check.violation === "nested_contains") {
        setError(t(key, { list: listName(check.conflictList), path: check.conflictPath }));
      } else {
        setError(t(key));
      }
      return;
    }
    props.onConfirm(check.path);
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => { if (!open) props.onCancel(); }}>
      <DialogPortal>
        <DialogOverlay forceRender className="z-[65] bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={title}
          className="fixed start-1/2 top-1/2 z-[70] flex w-[min(576px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] px-6 py-6 shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <div className="flex items-center justify-between gap-4">
            <span className="text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">{title}</span>
            <button
              type="button"
              aria-label={t("mw_settings.common.close")}
              className="rounded p-1 text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
              onClick={props.onCancel}
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
              <span className="text-[var(--mw-error)]">*</span> {t(`${KEY}.entry.label`)}
            </span>
            <MwInput
              value={value}
              onChange={(next) => {
                setValue(next);
                setError(null);
              }}
              placeholder={t(`${KEY}.entry.placeholder`)}
              aria-label={t(`${KEY}.entry.label`)}
            />
            <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">
              {t(props.platform === "windows" ? `${KEY}.entry.hint_windows` : `${KEY}.entry.hint_posix`)}
            </span>
            {error ? (
              <span
                role="alert"
                title={error}
                className="block max-h-32 overflow-y-auto break-all text-[14px] leading-[22px] text-[var(--mw-error)]"
              >
                {error}
              </span>
            ) : null}
          </div>

          <div className="flex items-center justify-center gap-6 pt-2">
            <MwButton variant="secondary" onClick={props.onCancel}>
              {t(`${KEY}.action.cancel`)}
            </MwButton>
            <MwButton onClick={confirm}>{t(`${KEY}.action.confirm`)}</MwButton>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
