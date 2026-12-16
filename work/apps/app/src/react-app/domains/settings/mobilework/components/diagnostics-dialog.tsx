/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Check, Copy, RotateCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import {
  engineDoctor,
  engineInfo,
  openworkServerInfo,
  openworkServerRestart,
  type EngineDoctorResult,
  type EngineInfo,
  type OpenworkServerInfo,
} from "@/app/lib/desktop";
import { isElectronRuntime } from "@/app/utils";
import { t } from "@/i18n";
import { redactMobileWorkDiagnosticText } from "@openwork/types/error-diagnostics";
import { MwButton } from "../kit";
import type { MobileWorkError } from "../../../shared/errors/mobilework-error";
import { resolveMobileWorkError } from "../../../shared/errors/mobilework-error";
import { MobileWorkErrorDisplay } from "../../../shared/errors/mobilework-error-display";

type Snapshot = {
  server: OpenworkServerInfo | null;
  engine: EngineInfo | null;
  doctor: EngineDoctorResult | null;
};

const DASH = "—";

function yesNo(value: boolean | null | undefined) {
  return value === true ? t("mw_settings.common.yes") : t("mw_settings.common.no");
}

function presence(value: string | null | undefined) {
  return value && value.trim().length > 0
    ? t("mw_settings.diagnostics.configured")
    : t("mw_settings.diagnostics.not_configured");
}

/**
 * Builds a plain-text diagnostics report that the user can copy and send back.
 * Secrets (tokens / passwords) are reduced to a presence flag, never printed.
 */
function buildReport(snapshot: Snapshot): string {
  const { server, engine, doctor } = snapshot;
  const lines: string[] = [];
  lines.push(t("mw_settings.diagnostics.report_title"));
  lines.push(t("mw_settings.diagnostics.report_time", { time: new Date().toISOString() }));
  lines.push("");

  lines.push(t("mw_settings.diagnostics.report_server"));
  lines.push(`  running: ${yesNo(server?.running)}`);
  lines.push(`  baseUrl: ${server?.baseUrl ?? DASH}`);
  lines.push(`  host:port: ${server?.host ?? DASH}:${server?.port ?? DASH}`);
  lines.push(`  pid: ${server?.pid ?? DASH}`);
  lines.push(`  clientToken: ${presence(server?.clientToken)}`);
  lines.push(`  ownerToken: ${presence(server?.ownerToken)}`);
  lines.push(`  hostToken: ${presence(server?.hostToken)}`);
  lines.push(t("mw_settings.diagnostics.report_managed_opencode", {
    path: server?.managedOpencodeBinPath ?? DASH,
    source: server?.managedOpencodeBinSource ?? DASH,
  }));
  lines.push("");

  lines.push(t("mw_settings.diagnostics.report_engine"));
  lines.push(`  running: ${yesNo(engine?.running)}`);
  lines.push(`  runtime: ${engine?.runtime ?? DASH}`);
  lines.push(`  baseUrl: ${engine?.baseUrl ?? DASH}`);
  lines.push(`  projectDir: ${engine?.projectDir ?? DASH}`);
  lines.push(`  pid: ${engine?.pid ?? DASH}`);
  lines.push(`  binPath: ${engine?.opencodeBinPath ?? DASH} (${engine?.opencodeBinSource ?? DASH})`);
  lines.push("");

  lines.push(t("mw_settings.diagnostics.report_doctor"));
  lines.push(`  found: ${yesNo(doctor?.found)}`);
  lines.push(`  resolvedPath: ${doctor?.resolvedPath ?? DASH} (${doctor?.resolvedSource ?? DASH})`);
  lines.push(`  version: ${doctor?.version ?? DASH}`);
  lines.push(`  supportsServe: ${yesNo(doctor?.supportsServe)}`);
  if (doctor?.notes?.length) lines.push(`  notes: ${doctor.notes.join(" | ")}`);
  if (doctor?.serveHelpStderr) lines.push(`  serveHelpStderr: ${doctor.serveHelpStderr}`);
  lines.push("");

  lines.push(t("mw_settings.diagnostics.report_server_stderr"));
  lines.push(server?.lastStderr?.trim() || DASH);
  lines.push("");
  lines.push(t("mw_settings.diagnostics.report_engine_stderr"));
  lines.push(engine?.lastStderr?.trim() || DASH);

  const report = lines.join("\n");
  return redactMobileWorkDiagnosticText(report);
}

function Field(props: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <span className="shrink-0 text-[13px] text-[var(--mw-gray-3)]">{props.label}</span>
      <span
        className={`min-w-0 break-all text-end text-[13px] text-[var(--mw-gray-1)] ${props.mono ? "font-mono" : ""}`}
      >
        {props.value}
      </span>
    </div>
  );
}

function StderrBlock(props: { title: string; text: string | null | undefined }) {
  const text = props.text?.trim();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-medium text-[var(--mw-gray-2)]">{props.title}</span>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-gray-9)] px-3 py-2 font-mono text-[12px] leading-5 text-[var(--mw-gray-1)]">
        {text || t("mw_settings.diagnostics.no_output")}
      </pre>
    </div>
  );
}

export function DiagnosticsDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ server: null, engine: null, doctor: null });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<MobileWorkError | null>(null);
  const [copied, setCopied] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const desktop = isElectronRuntime();

  const refresh = useCallback(async () => {
    if (!desktop) return;
    setLoading(true);
    setError(null);
    try {
      const [server, engine, doctor] = await Promise.all([
        openworkServerInfo().then((value) => value as OpenworkServerInfo).catch(() => null),
        engineInfo().then((value) => value as EngineInfo).catch(() => null),
        engineDoctor().then((value) => value as EngineDoctorResult).catch(() => null),
      ]);
      setSnapshot({ server, engine, doctor });
    } catch (err) {
      setError(resolveMobileWorkError("ipcDesktopFailed"));
    } finally {
      setLoading(false);
    }
  }, [desktop]);

  useEffect(() => {
    if (props.open) void refresh();
  }, [props.open, refresh]);

  const onCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildReport(snapshot));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable; ignore.
    }
  }, [snapshot]);

  const onRestart = useCallback(async () => {
    setRestarting(true);
    try {
      await openworkServerRestart({ remoteAccessEnabled: false }).catch(() => undefined);
      await refresh();
    } finally {
      setRestarting(false);
    }
  }, [refresh]);

  const { server, engine, doctor } = snapshot;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.diagnostics.title")}
          className="fixed start-1/2 top-1/2 z-[60] flex max-h-[min(640px,calc(100%-2rem))] w-[min(560px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.18)] outline-none"
        >
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
            <span className="text-[16px] font-medium text-[var(--mw-gray-1)]">{t("mw_settings.diagnostics.title")}</span>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {!desktop ? (
              <p className="text-[14px] text-[var(--mw-gray-3)]">{t("mw_settings.diagnostics.desktop_only")}</p>
            ) : (
              <div className="flex flex-col gap-4">
                <p className="text-[13px] leading-5 text-[var(--mw-gray-3)]">
                  {t("mw_settings.diagnostics.description")}
                </p>

                <section className="rounded-[8px] border border-[var(--mw-gray-6)] p-3">
                  <div className="mb-1 text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.diagnostics.server")}</div>
                  <Field label={t("mw_settings.diagnostics.running")} value={yesNo(server?.running)} />
                  <Field label={t("mw_settings.diagnostics.base_url")} value={server?.baseUrl ?? DASH} mono />
                  <Field label={t("mw_settings.diagnostics.port")} value={server?.port != null ? String(server.port) : DASH} mono />
                  <Field label={t("mw_settings.diagnostics.client_token")} value={presence(server?.clientToken)} />
                  <Field label={t("mw_settings.diagnostics.managed_opencode")} value={server?.managedOpencodeBinPath ?? DASH} mono />
                </section>

                <section className="rounded-[8px] border border-[var(--mw-gray-6)] p-3">
                  <div className="mb-1 text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.diagnostics.engine")}</div>
                  <Field label={t("mw_settings.diagnostics.running")} value={yesNo(engine?.running)} />
                  <Field label={t("mw_settings.diagnostics.base_url")} value={engine?.baseUrl ?? DASH} mono />
                  <Field label={t("mw_settings.diagnostics.pid")} value={engine?.pid != null ? String(engine.pid) : DASH} mono />
                  <Field label={t("mw_settings.diagnostics.opencode_path")} value={engine?.opencodeBinPath ?? DASH} mono />
                </section>

                <section className="rounded-[8px] border border-[var(--mw-gray-6)] p-3">
                  <div className="mb-1 text-[13px] font-medium text-[var(--mw-gray-2)]">{t("mw_settings.diagnostics.doctor")}</div>
                  <Field label={t("mw_settings.diagnostics.found")} value={yesNo(doctor?.found)} />
                  <Field label={t("mw_settings.diagnostics.version")} value={doctor?.version ?? DASH} mono />
                  <Field label={t("mw_settings.diagnostics.supports_serve")} value={yesNo(doctor?.supportsServe)} />
                  {doctor?.notes?.length ? <Field label={t("mw_settings.diagnostics.notes")} value={doctor.notes.join(" | ")} /> : null}
                </section>

                <StderrBlock title={t("mw_settings.diagnostics.server_stderr")} text={server?.lastStderr} />
                <StderrBlock title={t("mw_settings.diagnostics.engine_stderr")} text={engine?.lastStderr} />

                {error ? (
                  <MobileWorkErrorDisplay
                    error={error}
                    variant="standard"
                    className="text-[13px] text-[var(--mw-danger)]"
                  />
                ) : null}
              </div>
            )}
          </div>

          {desktop ? (
            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--mw-gray-6)] px-4 py-3">
              <MwButton variant="secondary" size="sm" disabled={loading} onClick={() => void refresh()}>
                <RotateCw size={14} className={loading ? "animate-spin" : ""} />
                {t("mw_settings.common.refresh")}
              </MwButton>
              <MwButton variant="secondary" size="sm" disabled={restarting} onClick={() => void onRestart()}>
                {restarting ? t("mw_settings.diagnostics.restarting") : t("mw_settings.diagnostics.restart")}
              </MwButton>
              <MwButton variant="primary" size="sm" onClick={() => void onCopy()}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? t("mw_settings.common.copied") : t("mw_settings.diagnostics.copy")}
              </MwButton>
            </footer>
          ) : null}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
