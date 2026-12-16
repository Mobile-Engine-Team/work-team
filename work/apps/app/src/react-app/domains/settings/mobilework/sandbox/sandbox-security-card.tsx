/** @jsxImportSource react */
import { useState } from "react";
import { ChevronRight } from "lucide-react";

import { t } from "@/i18n";
import {
  sandboxToggleNeedsEngineRestart,
  useRunningSandboxTaskCount,
} from "@/react-app/domains/shared/sandbox-engine-restart";
import { MwConfirmDialog } from "../components/mw-confirm-dialog";
import { MwButton, MwSwitch } from "../kit";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";
import type { SandboxSettings } from "./use-sandbox-settings";

function Divider() {
  return <span aria-hidden className="block h-px w-full bg-[var(--mw-gray-7)]" />;
}

function EntryRow(props: { title: string; description: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className="flex w-full items-center justify-between gap-4 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{props.title}</span>
        <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
          {props.description}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-[var(--mw-gray-4)]" aria-hidden />
    </button>
  );
}

/**
 * 安全与审计页的沙箱安全卡片（PRD 4.1）：开关与文件安全入口。处置模式、审批超时与
 * 超时默认决策已按产品口径固定（默认防护 / 永不超时 / 超时拒绝），不再暴露可编辑控件。
 * 数据由页面持有后传入，与文件安全子页共用同一份状态；开关保存后按引擎的
 * restartRequired 重启托管引擎生效；有运行中任务时先确认。
 */
export function SandboxSecurityCard(props: { settings: SandboxSettings; onOpenFileSecurity: () => void }) {
  const { client, status, policy, busy, visible, reloadPolicy, saveEnabled } = props.settings;
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [confirmingOn, setConfirmingOn] = useState(false);
  const runningTaskCount = useRunningSandboxTaskCount();

  // 旧引擎（404）与本机没有沙箱组件（macOS）：整张卡片不展示。
  if (!visible) return null;

  const current = status.kind === "ready" ? status.status : null;
  const policyValue = policy.kind === "ready" ? policy.policy : null;

  return (
    <>
      <div className="flex flex-col gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">{t(`${KEY}.title`)}</span>
            <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
              {t(`${KEY}.desc`)}
            </span>
          </div>
          <MwSwitch
            checked={current?.enabled ?? false}
            onCheckedChange={(next) => {
              if (!client || busy || current?.supported !== true) return;
              if (!next) {
                setConfirmingOff(true);
                return;
              }
              // 开启同样要换引擎进程；有任务在跑时先让用户决定是否打断。
              if (sandboxToggleNeedsEngineRestart(current, true) && runningTaskCount > 0) {
                setConfirmingOn(true);
                return;
              }
              void saveEnabled(true);
            }}
            disabled={busy || !client || current?.supported !== true}
            tone="success"
            aria-label={t(`${KEY}.title`)}
          />
        </div>

        <Divider />

        <EntryRow
          title={t(`${KEY}.file_security.title`)}
          description={t(`${KEY}.file_security.desc`)}
          disabled={policyValue === null || busy}
          onClick={props.onOpenFileSecurity}
        />

        {policy.kind === "error" ? (
          <span className="flex items-center gap-3">
            <span role="alert" className="text-[14px] font-normal leading-[22px] text-[var(--mw-error)]">
              {t(`${KEY}.read_failed`)}
            </span>
            <MwButton variant="secondary" size="sm" disabled={busy} onClick={() => void reloadPolicy()}>
              {t("sandbox.retry")}
            </MwButton>
          </span>
        ) : null}
      </div>

      <MwConfirmDialog
        open={confirmingOff}
        onOpenChange={setConfirmingOff}
        title={t(`${KEY}.close.title`)}
        description={
          <span className="flex flex-col gap-3">
            <span>{t(`${KEY}.close.body`)}</span>
            <span className="rounded-[6px] bg-[var(--mw-error-surface)] px-4 py-3 text-left text-[14px] leading-[22px] text-[var(--mw-error)]">
              {t(`${KEY}.close.warning`)}
            </span>
            {sandboxToggleNeedsEngineRestart(current, false) && runningTaskCount > 0 ? (
              <span className="rounded-[6px] bg-[var(--mw-error-surface)] px-4 py-3 text-left text-[14px] leading-[22px] text-[var(--mw-error)]">
                {t("sandbox.restart_busy", { count: runningTaskCount })}
              </span>
            ) : null}
          </span>
        }
        tone="danger"
        confirmLabel={t(`${KEY}.close.confirm`)}
        cancelLabel={t(`${KEY}.close.cancel`)}
        busy={busy}
        onConfirm={() => {
          void (async () => {
            if (await saveEnabled(false)) setConfirmingOff(false);
          })();
        }}
      />

      <MwConfirmDialog
        open={confirmingOn}
        onOpenChange={setConfirmingOn}
        title={t("sandbox.restart_busy_title")}
        description={t("sandbox.restart_busy", { count: runningTaskCount })}
        tone="danger"
        confirmLabel={t("sandbox.restart_confirm")}
        cancelLabel={t(`${KEY}.close.cancel`)}
        busy={busy}
        onConfirm={() => {
          void (async () => {
            if (await saveEnabled(true)) setConfirmingOn(false);
          })();
        }}
      />
    </>
  );
}
