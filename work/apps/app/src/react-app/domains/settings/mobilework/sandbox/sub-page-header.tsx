/** @jsxImportSource react */
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

import { t } from "@/i18n";
import { SANDBOX_SETTINGS_KEY as KEY } from "./sandbox-key";

/**
 * 沙箱子页头部（高保 74:025587）：左起 18×18 返回图标 + 20px 标题；右侧可放页签/操作。
 * 返回只保留图标，不再显示「返回」文字或描边按钮。
 */
export function SandboxSubPageHeader(props: { title: string; onBack: () => void; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={props.onBack}
        aria-label={t(`${KEY}.action.back`)}
        className="flex size-[18px] shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]"
      >
        <ChevronLeft className="size-[18px]" aria-hidden />
      </button>
      <span className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">{props.title}</span>
      {props.right ? <div className="ml-auto shrink-0">{props.right}</div> : null}
    </div>
  );
}
