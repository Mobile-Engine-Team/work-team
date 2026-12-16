/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

import { t } from "@/i18n";
import type { MobileWorkError } from "./mobilework-error";
import { formatMobileWorkErrorTitle } from "./mobilework-error";
import { buildMobileWorkErrorDiagnosticReport, createMobileWorkErrorReporter } from "./mobilework-error-diagnostics";

/** 只上报不渲染：登录页不展示错误标题，但仍需保留诊断上报。 */
export function MobileWorkErrorReporter({ error }: { error: MobileWorkError }) {
  const [reportError] = useState(createMobileWorkErrorReporter);
  useEffect(() => reportError(error), [error, reportError]);
  return null;
}

type MobileWorkErrorDisplayProps = {
  error: MobileWorkError;
  variant: "compact" | "standard";
  className?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  showDiagnosticDetails?: boolean;
  /** 标题后是否附带产品错误码。登录页单行 toast 关闭，码只进诊断上报。 */
  showCode?: boolean;
};

export function MobileWorkErrorDisplay({
  error,
  variant,
  className,
  titleClassName,
  descriptionClassName,
  showDiagnosticDetails = false,
  showCode = true,
}: MobileWorkErrorDisplayProps) {
  const [copied, setCopied] = useState(false);
  const [reportError] = useState(createMobileWorkErrorReporter);
  const title = showCode ? formatMobileWorkErrorTitle(error) : error.title;
  useEffect(() => reportError(error), [error, reportError]);
  if (variant === "compact") {
    return <span className={className ?? titleClassName}>{title}</span>;
  }

  return (
    <div className={className} data-error-code={error.code}>
      <p className={titleClassName}>{title}</p>
      <p className={descriptionClassName}>{error.description}</p>
      {showDiagnosticDetails ? (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer">{t("errors.diagnostics.details")}</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-dls-border p-2">
            {buildMobileWorkErrorDiagnosticReport(error)}
          </pre>
        </details>
      ) : null}
      <button
        type="button"
        className="mt-2 inline-flex items-center gap-1 text-xs text-gray-10 hover:text-gray-12"
        onClick={() => {
          if (!navigator.clipboard) return;
          void navigator.clipboard.writeText(buildMobileWorkErrorDiagnosticReport(error))
            .then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1_500);
            })
            .catch(() => undefined);
        }}
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
        {copied ? t("errors.diagnostics.copied") : t("errors.diagnostics.copy")}
      </button>
    </div>
  );
}
