/** @jsxImportSource react */
import { Info } from "lucide-react";
import { useRef } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useConversationMemoryRunning } from "@/react-app/domains/shared/conversation-memory-runs";
import { pendingConfigHintKey } from "@/react-app/domains/shared/pending-config-hint";
import { readActiveWorkspaceId } from "@/react-app/shell/session-memory";

/**
 * 「未生效」徽标 —— 技能发布及需要引擎重载的其他配置项（MCP / 插件 / 专家 / 连接器…）已保存、
 * 但引擎还没生效时的统一标识。
 *
 * 判据由调用方给出（技能用服务端 `pendingSkillIds`，其它配置项用
 * `pending-config-items-store` 的按项标记）；本组件只负责呈现，不自行判断是否生效。
 * hover 显示原因与处理动作。技能调用重新发布；其他配置项调用配置重载，
 * 具体动作由调用方提供。
 *
 * **「立即生效」必须在 pointerdown 阶段执行**：徽标常挂在 Popover / 下拉弹层里的行上，而
 * tooltip 内容是 portal 到 body 的（在弹层 DOM 之外）——按下去会先被弹层当成「外部点击」
 * 卸载掉，`click` 永远到不了按钮，表现为「点了立即生效没效果」。这里在捕获阶段就地执行并
 * 阻止传播：动作先发生，弹层关不关都不影响；键盘激活（click 且 detail === 0）照常支持。
 */
export function PendingConfigBadge(props: {
  /** 省略则只提示、不给动作。动作由所属配置类型提供，技能不会触发引擎重载。 */
  onApplyNow?: () => void | Promise<void>;
  className?: string;
  kind?: "skill" | "config";
}) {
  const configHint = pendingConfigHintKey(useConversationMemoryRunning(readActiveWorkspaceId() ?? ""));
  const applyRef = useRef(props.onApplyNow);
  applyRef.current = props.onApplyNow;
  const detachRef = useRef<(() => void) | null>(null);
  const handledByPointerRef = useRef(false);

  /**
   * **callback ref**，不是 mount effect：tooltip 内容是懒挂载的（hover 才创建），
   * 徽标挂载那一刻按钮还不存在——用 `useEffect(() => …, [])` 会在 `ref.current === null`
   * 时静默跳过、监听从来没挂上（这正是「点了立即生效还是没效果」的原因）。
   */
  const attachPointerHandler = (element: HTMLButtonElement | null) => {
    detachRef.current?.();
    detachRef.current = null;
    if (!element) return;
    const handler = (event: PointerEvent) => {
      handledByPointerRef.current = true;
      // preventDefault 抑制随后的 click（不重复触发）；stopPropagation 让后续监听看不到这次按下。
      event.preventDefault();
      event.stopPropagation();
      void applyRef.current?.();
    };
    element.addEventListener("pointerdown", handler, true);
    detachRef.current = () => element.removeEventListener("pointerdown", handler, true);
  };

  const badge = (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-[4px] bg-[var(--mw-gray-8)] px-1.5 text-[11px] font-normal leading-[18px] text-[var(--mw-gray-3)]",
        props.className,
      )}
    >
      <Info size={11} strokeWidth={1.8} aria-hidden />
      {t("skill.pending_badge")}
    </span>
  );

  if (!props.onApplyNow) return badge;

  const applyNow = () => void props.onApplyNow?.();

  return (
    <Tooltip>
      <TooltipTrigger render={badge} />
      <TooltipContent side="top">
        <div className="flex flex-col gap-1.5">
          <span>{t(props.kind === "skill" ? "skill.pending_hint_publish" : configHint)}</span>
          <button
            ref={attachPointerHandler}
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              // 指针路径已在 pointerdown 阶段执行过，这里只负责键盘激活（Enter/Space）。
              if (handledByPointerRef.current) {
                handledByPointerRef.current = false;
                return;
              }
              applyNow();
            }}
            className="self-start rounded-[4px] px-1.5 py-0.5 text-[12px] leading-4 text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-gray-8)]"
          >
            {t(props.kind === "skill" ? "skill.retry_publish" : "skill.apply_now")}
          </button>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
