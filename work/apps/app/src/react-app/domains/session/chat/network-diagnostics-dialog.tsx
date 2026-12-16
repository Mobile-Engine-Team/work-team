/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, CircleAlert, RefreshCw, X } from "lucide-react";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { runNetworkDiagnostics } from "@/react-app/domains/session/network-diagnostics-client";
import { useEscapeClose } from "@/react-app/domains/settings/mobilework/lib/use-escape-close";
import type {
  NetworkCheckItem,
  NetworkCheckItemId,
  NetworkCheckReport,
  NetworkCheckTarget,
} from "@openwork/types/network-diagnostics";

type NetworkDiagnosticsDialogProps = {
  open: boolean;
  onClose: () => void;
  /** 会话使用的模型端点；缺省由主进程取运行时网关。 */
  endpoint?: string | null;
};

const ITEM_LABELS: Record<NetworkCheckItemId, string> = {
  proxy: "session.network_diagnostics.item.proxy",
  hosts: "session.network_diagnostics.item.hosts",
  service: "session.network_diagnostics.item.service",
  tcp: "session.network_diagnostics.item.tcp",
  "packet-loss": "session.network_diagnostics.item.packet_loss",
};

const ITEM_ORDER: NetworkCheckItemId[] = ["proxy", "hosts", "service", "tcp", "packet-loss"];

function formatCheckedAt(value: number): string {
  const date = new Date(value);
  const pad = (input: number) => String(input).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function durationLabel(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return ms >= 1_000 ? `${(ms / 1_000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

function proxyLabel(proxy: NetworkCheckTarget["proxy"] | undefined): string {
  if (!proxy || proxy.kind === "none") return t("session.network_diagnostics.proxy_mode_none");
  return t("session.network_diagnostics.proxy_value", {
    scheme: proxy.kind.toUpperCase(),
    address: proxy.address,
  });
}

/** 把主进程的排障原因翻成用户能懂的短句，不把 ECONNREFUSED 这类原始码直接上屏。 */
function diagnosticReasonText(entry: NetworkCheckItem): string {
  const diagnostic = (entry.diagnostic ?? "").toLowerCase();
  if (diagnostic.includes("timeout")) return t("session.network_diagnostics.reason_timeout");
  if (diagnostic.includes("econnrefused") || diagnostic.includes("refused")) {
    return t("session.network_diagnostics.reason_refused");
  }
  if (diagnostic.includes("enotfound") || diagnostic.includes("eai_again") || diagnostic.includes("getaddrinfo")) {
    return t("session.network_diagnostics.reason_dns");
  }
  return t("session.network_diagnostics.reason_unknown");
}

/** 用户文案只在渲染层组装；主进程只返回状态、观测值与排障原因。 */
function itemDescription(id: NetworkCheckItemId, entry: NetworkCheckItem | undefined): string {
  if (!entry) return t("session.network_diagnostics.checking");
  if (entry.diagnostic === "endpoint-missing") return t("session.network_diagnostics.endpoint_missing");
  if (entry.diagnostic === "invalid-endpoint") return t("session.network_diagnostics.invalid_endpoint");
  switch (id) {
    case "proxy":
      if (entry.status === "pass") {
        return entry.observed
          ? t("session.network_diagnostics.proxy_ok")
          : t("session.network_diagnostics.proxy_none");
      }
      // 失败原因取 diagnostic（超时/拒绝），不要把代理地址当成原因。
      return t("session.network_diagnostics.proxy_fail", { reason: diagnosticReasonText(entry) });
    case "hosts":
      if (entry.status === "pass") {
        if (entry.diagnostic === "no-dns-record") return t("session.network_diagnostics.hosts_no_dns");
        return entry.observed && entry.observed !== "No explicit hosts entry"
          ? t("session.network_diagnostics.hosts_match")
          : t("session.network_diagnostics.hosts_none");
      }
      return entry.diagnostic === "hosts-conflict"
        ? t("session.network_diagnostics.hosts_conflict")
        : t("session.network_diagnostics.hosts_dns_failed", { reason: diagnosticReasonText(entry) });
    case "service":
      // 服务项的原因为 HTTP 状态码（observed），比错误码更直观。
      return entry.status === "pass"
        ? t("session.network_diagnostics.service_ok")
        : t("session.network_diagnostics.service_fail", {
          reason: entry.observed ?? diagnosticReasonText(entry),
        });
    case "tcp":
      return entry.status === "pass"
        ? t("session.network_diagnostics.tcp_ok")
        : t("session.network_diagnostics.tcp_fail", { reason: diagnosticReasonText(entry) });
    case "packet-loss":
      if (entry.status === "skipped") return t("session.network_diagnostics.icmp_unavailable");
      return entry.status === "pass"
        ? t("session.network_diagnostics.icmp_ok")
        : t("session.network_diagnostics.icmp_loss");
  }
}

function StatusPill({ status }: { status: NetworkCheckItem["status"] | "checking" }) {
  if (status === "checking") {
    return (
      <span className="inline-flex h-[26px] w-[56px] items-center justify-center rounded-full bg-[var(--mw-gray-9)] text-xs leading-5 text-[var(--mw-gray-3)]">
        {t("session.network_diagnostics.checking")}
      </span>
    );
  }
  const pass = status === "pass";
  const skipped = status === "skipped";
  return (
    <span
      className={cn(
        "inline-flex h-[26px] w-[56px] items-center gap-1 rounded-full px-2 text-xs leading-5",
        pass
          ? "bg-[var(--mw-success-normal-bg)] text-[var(--mw-success-normal)]"
          : skipped
            ? "bg-[var(--mw-gray-9)] text-[var(--mw-gray-3)]"
            : "bg-[var(--mw-error-surface)] text-[var(--mw-error)]",
      )}
    >
      {pass ? <CheckCircle2 size={12} /> : skipped ? null : <CircleAlert size={12} />}
      {t(
        pass
          ? "session.network_diagnostics.pass"
          : skipped
            ? "session.network_diagnostics.skipped"
            : "session.network_diagnostics.fail",
      )}
    </span>
  );
}

function DataRow({ title, description, meta }: {
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="flex min-h-[74px] items-center gap-4 rounded-[10px] bg-[var(--mw-gray-9)] px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium leading-6 text-[var(--mw-gray-1)]">{title}</p>
        {description ? (
          <p className="mt-0.5 text-xs leading-5 text-[var(--mw-gray-3)]">{description}</p>
        ) : null}
      </div>
      {meta ? <div className="flex shrink-0 items-center gap-3">{meta}</div> : null}
    </div>
  );
}

/**
 * 网络检测弹窗（SRS v1.1 4.2.7，高保真 mobile11.03 layer 341:47623）。
 * header 固定、body 滚动；检测中重复点击不会二次发起。
 */
export function NetworkDiagnosticsDialog({ open, onClose, endpoint }: NetworkDiagnosticsDialogProps) {
  const [report, setReport] = useState<NetworkCheckReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(0);

  useEscapeClose(open, onClose);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setReport(null);
    setLoading(true);
    setError(null);
    void runNetworkDiagnostics(endpoint ?? null)
      .then((next) => {
        if (!cancelled) setReport(next);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // 桥或主进程出错时这里必须留痕：弹窗只给统一文案，日志是唯一的现场。
        console.warn("[network-diagnostics] 检测失败", error);
        setError(t("session.network_diagnostics.failed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, endpoint, requestId]);

  if (!open) return null;

  const retest = () => {
    if (loading) return;
    setRequestId((value) => value + 1);
  };

  const itemById = new Map((report?.items ?? []).map((item) => [item.id, item]));
  const overall = loading ? "checking" : report ? report.overall : "checking";

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40" onMouseDown={onClose}>
      <div
        className="flex max-h-[calc(100vh-120px)] w-[700px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-[10px] bg-[var(--mw-surface)] shadow-[0_5px_12px_rgba(59,64,80,0.1)]"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("session.network_diagnostics.title")}
      >
        <div className="shrink-0 px-6 pt-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-medium leading-7 text-[var(--mw-gray-1)]">
                {t("session.network_diagnostics.title")}
              </h2>
              <p className="mt-1.5 text-xs leading-5 text-[var(--mw-gray-3)]">
                {report
                  ? t("session.network_diagnostics.last_check", {
                    time: formatCheckedAt(report.checkedAt),
                  })
                  : t("session.network_diagnostics.checking")}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={retest}
                disabled={loading}
                className="inline-flex h-[30px] items-center gap-1.5 rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 text-sm leading-[22px] text-[var(--mw-gray-2)] transition-colors hover:bg-[var(--mw-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw size={14} className={loading ? "animate-spin" : undefined} />
                {t("session.network_diagnostics.retest")}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label={t("session.network_diagnostics.close")}
                className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-[8px] text-[var(--mw-gray-2)] transition-colors hover:bg-[var(--mw-hover)]"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>
        <div className="mt-6 h-px shrink-0 bg-[var(--mw-gray-6)]" />

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-5">
          {error ? (
            <p className="py-10 text-center text-sm text-[var(--mw-error)]">{error}</p>
          ) : null}

          <section className="space-y-2.5">
            <h3 className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
              {t("session.network_diagnostics.overview")}
            </h3>
            <DataRow
              title={t("session.network_diagnostics.health")}
              description={
                loading || !report
                  ? t("session.network_diagnostics.checking")
                  : t(report.overall === "pass"
                    ? "session.network_diagnostics.overall_pass"
                    : "session.network_diagnostics.overall_fail")
              }
              meta={<StatusPill status={overall} />}
            />
          </section>

          <section className="mt-6 space-y-2.5">
            <h3 className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
              {t("session.network_diagnostics.target")}
            </h3>
            <DataRow
              title={t("session.network_diagnostics.endpoint")}
              description={t("session.network_diagnostics.endpoint_desc")}
              meta={<span className="text-sm leading-[22px] text-[var(--mw-gray-2)]">{report?.target.endpoint ?? "—"}</span>}
            />
            <DataRow
              title={t("session.network_diagnostics.host")}
              description={report ? `${report.target.protocol.toUpperCase()} · ${report.target.host}` : ""}
              meta={
                <span className="text-sm leading-[22px] text-[var(--mw-gray-2)]">
                  {report ? `${report.target.host}:${report.target.port}` : "—"}
                </span>
              }
            />
            <DataRow
              title={t("session.network_diagnostics.proxy")}
              meta={<span className="text-sm leading-[22px] text-[var(--mw-gray-2)]">{proxyLabel(report?.target.proxy)}</span>}
            />
          </section>

          <section className="mt-6 space-y-2.5">
            <h3 className="text-sm leading-[22px] text-[var(--mw-gray-3)]">
              {t("session.network_diagnostics.checks")}
            </h3>
            {ITEM_ORDER.map((id) => {
              const entry = itemById.get(id);
              return (
                <DataRow
                  key={id}
                  title={t(ITEM_LABELS[id])}
                  description={itemDescription(id, entry)}
                  meta={
                    <>
                      {entry?.observed ? (
                        <span className="text-sm leading-[22px] text-[var(--mw-gray-2)]">{entry.observed}</span>
                      ) : null}
                      {entry ? (
                        <span className="text-xs leading-5 text-[var(--mw-gray-3)]">
                          {durationLabel(entry.durationMs) ?? ""}
                        </span>
                      ) : null}
                      <StatusPill status={entry?.status ?? "checking"} />
                    </>
                  }
                />
              );
            })}
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
