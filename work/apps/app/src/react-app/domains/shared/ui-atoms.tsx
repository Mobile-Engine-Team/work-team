/** @jsxImportSource react */
import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

/** Toggle switch — 28×16（MasterGo 定时任务卡片），on 态用成功绿（与 WSToggle / MwSwitch 一致）。
 *  全仓库仅定时任务卡片使用；原来 40×22 的尺寸没有其他消费方，故按设计稿收敛成单一规格。 */
export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? "bg-[var(--mw-success-normal)]" : "bg-[var(--mw-gray-6)]"
      }`}
    >
      <span
        className={`inline-block size-3 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[14px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

/** Pill chip (prototype `.skill-chip` / `.tag`). */
export function Chip({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "primary" | "success" | "warning" }) {
  const tones: Record<string, string> = {
    default: "bg-[var(--mw-pill)] text-[var(--mw-gray-2)]",
    primary: "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]",
    // 半透明底在浅色里近似原浅绿/浅橙，深色下自动融入深底，不再是亮色块。
    success: "bg-[var(--mw-success-surface)] text-[var(--mw-success)]",
    warning: "bg-[var(--mw-warning-surface)] text-[var(--mw-warning)]",
  };
  return (
    <span className={`inline-flex items-center rounded-[14px] px-3 py-1 text-xs ${tones[tone]}`}>{children}</span>
  );
}

/** Horizontal filter-tab row (prototype `.filter-tags`). */
export function FilterTabs<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
            value === o.key
              ? "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white"
              : "border-[var(--mw-gray-6)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Inner tab bar (prototype `.inner-tabs`). */
export function InnerTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div className="flex gap-1 border-b border-dls-border">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChange(t.key)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            value === t.key
              ? "border-[var(--mw-brand)] text-[var(--mw-brand)]"
              : "border-transparent text-dls-text-secondary hover:text-dls-text-primary"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Primary brand button. */
export function BrandButton({
  children,
  onClick,
  variant = "primary",
  size = "md",
  type = "button",
  loading = false,
  disabled = false,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "outline" | "ghost";
  size?: "sm" | "md";
  type?: "button" | "submit";
  loading?: boolean;
  disabled?: boolean;
}) {
  const variants: Record<string, string> = {
    primary: "bg-[#0052D9] text-white hover:bg-[#003BA3]",
    outline: "border border-[var(--mw-gray-6)] text-[var(--mw-gray-1)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]",
    ghost: "text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]",
  };
  const sizes: Record<string, string> = { sm: "px-2.5 py-1 text-xs", md: "px-4 py-2 text-sm" };
  const iconSize = size === "sm" ? "size-3.5" : "size-4";
  const isDisabled = disabled || loading;
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={isDisabled}
      aria-busy={loading}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${variants[variant]} ${sizes[size]}`}
    >
      {loading ? (
        <span className="flex items-center gap-1">
          <Loader2 className={`${iconSize} animate-spin`} />
          {children}
        </span>
      ) : (
        children
      )}
    </button>
  );
}

/** Search input with brand focus ring. */
export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full max-w-sm rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-3.5 py-2 text-sm text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]"
    />
  );
}
