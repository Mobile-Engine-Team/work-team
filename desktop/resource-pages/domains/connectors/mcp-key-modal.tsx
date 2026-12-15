/** @jsxImportSource react */
import { useState } from "react";
import { ExternalLink, X } from "lucide-react";

import { t } from "@/i18n";

import type { ConnectorPreset } from "../shared/builtin-presets";
import { connectorDocUrl } from "./connector-docs";

/* ------------------------------------------------------------------ */
/*  MCP 密钥 modal（基础设置已写死在预置中，弹窗仅编辑密钥）             */
/*  供工具市场（tabs-connectors）与新建对话工具选择器（session-route）共用。 */
/* ------------------------------------------------------------------ */

const fieldLabel = "text-[16px] leading-6 text-[var(--mw-gray-2)]";
const fieldInput =
  "w-full rounded-[6px] border border-[var(--mw-dialog-field-border)] bg-[var(--mw-dialog-field-bg)] px-3 py-[11px] text-[14px] leading-6 text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]";

export function McpKeyModal({
  connector,
  saved,
  onClose,
  onSave,
}: {
  connector: ConnectorPreset;
  saved: Record<string, string>;
  onClose: () => void;
  onSave: (secrets: Record<string, string>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const s of connector.secrets ?? []) init[s.key] = saved[s.key] ?? s.default ?? "";
    return init;
  });
  // 必填校验的错误态(key → 提示语)。PresetMcpSecret 没有 required 字段,
  // 约定:没有 default 的 secret 即为必填 —— 有默认值的视为可选。
  const [errors, setErrors] = useState<Record<string, string>>({});
  const docUrl = connectorDocUrl(connector.id);

  const isRequired = (s: { default?: string }) => !s.default;

  const handleSave = () => {
    const nextErrors: Record<string, string> = {};
    for (const s of connector.secrets ?? []) {
      if (isRequired(s) && !(values[s.key] ?? "").trim()) {
        nextErrors[s.key] = `请输入${s.label}`;
      }
    }
    // 有缺失时不关闭弹窗,原地提示用户补全,避免空密钥被保存后直接用于连接。
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    onSave(values);
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--mw-dialog-overlay)]"
      data-composer-toolbar-retain=""
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-[576px] max-w-[92vw] flex-col rounded-lg bg-[var(--mw-dialog-surface)] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[20px] leading-7 font-medium text-[var(--mw-gray-1)]">
            {connector.name} · 密钥设置
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex size-6 items-center justify-center text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="mt-4 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-1">
          {/* ── 密钥 ── */}
          <section className="flex flex-col gap-4">
            <p className="text-[14px] leading-6 text-[var(--mw-gray-3)]">
              这些密钥仅保存在本机，连接时注入到 MCP 配置中。
            </p>
            {docUrl ? (
              <a
                href={docUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t("connector.docLink.aria", { name: connector.name })}
                className="inline-flex h-10 items-center gap-2.5 self-start rounded-lg border border-[var(--mw-brand-100)] bg-[var(--mw-brand-bg)] px-2.5 text-[14px] text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-100)]"
              >
                {t("connector.docLink.howToUse", { name: connector.name })}
                <ExternalLink className="size-4" />
              </a>
            ) : null}
            {(connector.secrets ?? []).map((s) => (
              <label key={s.key} className="flex flex-col gap-2">
                <span className={fieldLabel}>
                  {s.label}
                  {isRequired(s) ? <span className="ml-1 text-[var(--mw-error)]">*</span> : null}
                </span>
                <input
                  type="text"
                  className={`${fieldInput} ${errors[s.key] ? "border-[var(--mw-error)] focus:border-[var(--mw-error)]" : ""}`}
                  value={values[s.key] ?? ""}
                  onChange={(e) => {
                    const next = e.target.value;
                    setValues((prev) => ({ ...prev, [s.key]: next }));
                    // 开始输入即清除该项错误,避免提示一直挂着。
                    if (errors[s.key]) {
                      setErrors((prev) => {
                        const { [s.key]: _removed, ...rest } = prev;
                        return rest;
                      });
                    }
                  }}
                  placeholder={s.default ? "已预置默认值" : "请输入"}
                  autoComplete="off"
                  aria-invalid={errors[s.key] ? true : undefined}
                />
                {errors[s.key] ? (
                  <span className="text-[13px] leading-5 text-[var(--mw-error)]">{errors[s.key]}</span>
                ) : null}
              </label>
            ))}
          </section>
        </div>

        <div className="mt-5 flex items-center gap-8">
          <button
            type="button"
            onClick={onClose}
            className="h-10 flex-1 rounded-[4px] border border-[var(--mw-dialog-cancel-border)] bg-[var(--mw-dialog-cancel-bg)] text-[16px] leading-6 text-[var(--mw-dialog-cancel-fg)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="h-10 flex-1 rounded-[4px] bg-[var(--mw-brand)] text-[16px] leading-6 text-white transition-colors hover:bg-[var(--mw-brand-dark)]"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
