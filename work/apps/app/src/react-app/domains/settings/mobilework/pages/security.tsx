/** @jsxImportSource react */
import { useCallback, useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import { MwBlock, MwButton, MwCardRow, MwPageTitle, MwSwitch, MW_DARK_BRAND_BUTTON } from "../kit";
import { MwConfirmDialog } from "../components/mw-confirm-dialog";
import { SandboxAuditLogPage } from "../sandbox/audit-log-page";
import { FileSecurityPage } from "../sandbox/file-security-page";
import { SANDBOX_SETTINGS_KEY as SANDBOX_KEY } from "../sandbox/sandbox-key";
import { SandboxSecurityCard } from "../sandbox/sandbox-security-card";
import { useSandboxSettings } from "../sandbox/use-sandbox-settings";
import {
  fetchVenusguardGuard,
  patchVenusguardGuard,
  VenusGuardError,
} from "../venusguard/client";
import type { GuardSnapshot } from "../venusguard/api-types";
import { BehaviorAuditDialog } from "../venusguard/behavior-audit-dialog";
import { SessionAuditDialog } from "../venusguard/session-audit-dialog";

/**
 * 安全与审计页：Guard 总开关 + 行为审计 / 会话审计 / 沙箱审计日志入口。数据在打开时加载、开关操作自带刷新
 * (PATCH 响应即新快照);刻意不做自动轮询——开发规范 §2.10 禁止新增手写
 * 定时轮询,审计列表的「更新」按钮已覆盖手动刷新。
 *
 * 文件安全与沙箱审计日志两个子页在本页内渲染（高保：保留左侧设置栏，内容区换成子页），
 * 沙箱数据由本页持有，卡片与子页共用一份，返回时不重新取数。
 */
export function SecurityPage() {
  const [guard, setGuard] = useState<GuardSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [confirmingOff, setConfirmingOff] = useState(false)
  const [applying, setApplying] = useState(false)
  const [behaviorOpen, setBehaviorOpen] = useState(false)
  const [sessionOpen, setSessionOpen] = useState(false)
  const [fileSecurityOpen, setFileSecurityOpen] = useState(false)
  const [auditLogOpen, setAuditLogOpen] = useState(false)
  const sandbox = useSandboxSettings()

  const load = useCallback(async () => {
    try {
      setGuard(await fetchVenusguardGuard())
      setLoadError(null)
    } catch (error) {
      const message = error instanceof VenusGuardError ? error.message : String(error)
      setLoadError(message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /** 开:直接生效;关:先二次确认(「主动放弃安全防护」,与官方模型 MAF 开关同口径)。 */
  const requestToggle = (next: boolean) => {
    if (!guard) return
    if (!next) {
      setConfirmingOff(true)
      return
    }
    void applyGuard(true)
  }

  const applyGuard = async (enabled: boolean) => {
    if (!guard) return
    const previous = guard
    // 乐观更新;失败回滚,别让开关停在「已生效」的样子上(照官方模型 MAF 先例)。
    setGuard({ ...guard, enabled })
    setApplying(true)
    try {
      const next = await patchVenusguardGuard({ enabled })
      setGuard(next)
    } catch (error) {
      setGuard(previous)
      const message = error instanceof VenusGuardError ? error.message : String(error)
      toast.error(message)
    } finally {
      setApplying(false)
      setConfirmingOff(false)
    }
  }

  const locked = guard?.lock.locked === true
  const unavailable = loading || loadError !== null || guard === null

  return (
    <div className="[font-family:var(--mw-font-family-cn)]">
      {/* 子页打开时保留本页挂载（hidden 而非卸载），返回后开关与列表不重新取数、不闪。 */}
      <div className={cn("flex flex-col gap-6", (fileSecurityOpen || auditLogOpen) && "hidden")}>
        <MwPageTitle className="leading-7 font-medium">{t("mw_settings.security.title")}</MwPageTitle>

        <MwBlock title={t("mw_settings.security.section.security")}>
          <MwCardRow
            title={t("mw_settings.security.guard.title")}
            description={
              locked && guard ? (
                <span className="text-[var(--mw-danger)]">
                  {t("mw_settings.security.guard.locked", { message: guard.lock.message ?? guard.lock.reason ?? "" })}
                </span>
              ) : (
                t("mw_settings.security.guard.desc")
              )
            }
            control={
              <MwSwitch
                checked={guard?.enabled ?? false}
                onCheckedChange={requestToggle}
                disabled={unavailable || applying || locked}
                tone="success"
                aria-label={t("mw_settings.security.guard.title")}
              />
            }
          />
          <SandboxSecurityCard settings={sandbox} onOpenFileSecurity={() => setFileSecurityOpen(true)} />
        </MwBlock>

        {/* 稿：行为审计 / 会话审计各一独立 Gray9 圆角卡，间距 16px，非同框分隔线。 */}
        <MwBlock title={t("mw_settings.security.section.audit")}>
          <div className="flex flex-col gap-4">
            <AuditEntry
              title={t("mw_settings.security.behavior.title")}
              description={t("mw_settings.security.behavior.desc")}
              onOpen={() => setBehaviorOpen(true)}
            />
            <AuditEntry
              title={t("mw_settings.security.session.title")}
              description={t("mw_settings.security.session.desc")}
              onOpen={() => setSessionOpen(true)}
            />
            {/* 旧引擎没有沙箱审计数据源、macOS 本机没有沙箱组件：入口随沙箱卡片一起隐藏。 */}
            {sandbox.visible ? (
              <AuditEntry
                title={t(`${SANDBOX_KEY}.audit.title`)}
                description={t(`${SANDBOX_KEY}.audit.desc`)}
                onOpen={() => setAuditLogOpen(true)}
              />
            ) : null}
          </div>
        </MwBlock>
      </div>

      {fileSecurityOpen ? (
        <FileSecurityPage
          policy={sandbox.policy.kind === "ready" ? sandbox.policy.policy : null}
          onSave={sandbox.savePolicyInput}
          onBack={() => setFileSecurityOpen(false)}
        />
      ) : null}

      {auditLogOpen ? (
        <SandboxAuditLogPage client={sandbox.client?.sandbox ?? null} onBack={() => setAuditLogOpen(false)} />
      ) : null}

      <MwConfirmDialog
        open={confirmingOff}
        onOpenChange={setConfirmingOff}
        title={t("mw_settings.security.guard.confirm_title")}
        description={t("mw_settings.security.guard.confirm_desc")}
        tone="danger"
        icon={<CircleAlert className="size-6 text-[var(--mw-danger)]" />}
        showClose
        confirmFirst
        busy={applying}
        onConfirm={() => void applyGuard(false)}
      />

      <BehaviorAuditDialog open={behaviorOpen} onOpenChange={setBehaviorOpen} />
      <SessionAuditDialog open={sessionOpen} onOpenChange={setSessionOpen} />
    </div>
  )
}

function AuditEntry(props: { title: string; description: string; onOpen: () => void }) {
  return (
    <div className="flex min-h-[86px] items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{props.title}</span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">{props.description}</span>
      </div>
      <MwButton
        variant="secondary"
        size="sm"
        className={cn("border-[var(--mw-brand)] px-3 text-[16px] leading-6 text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]", MW_DARK_BRAND_BUTTON)}
        onClick={props.onOpen}
      >
        {t("mw_settings.security.entry.open")}
      </MwButton>
    </div>
  );
}
