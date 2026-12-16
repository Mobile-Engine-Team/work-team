/** @jsxImportSource react */
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { t } from "@/i18n";
import type { SlashCommandOption } from "@/app/types";
import type { SlashMenuGroup, SlashMenuSource } from "./slash-command";

type Props = {
  groups: readonly SlashMenuGroup[];
  onNavigateGroup: (source: SlashMenuSource) => void;
  renderItem: (item: SlashCommandOption, index: number) => ReactNode;
  empty: ReactNode;
};

/** 两组共享滚动区，分组名称只定位明细，不折叠列表。 */
export function SlashMenuSections(props: Props) {
  const id = useId();
  const viewportRef = useRef<HTMLDivElement>(null);
  const commandContentRef = useRef<HTMLDivElement>(null);
  const commandHeadingRef = useRef<HTMLDivElement>(null);
  const skillGroup = props.groups.find((group) => group.source === "skill");
  const commandGroup = props.groups.find((group) => group.source === "command");

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const headingHeight = commandHeadingRef.current?.offsetHeight ?? 0;
    // 键盘定位时给顶部常驻的指令栏留出空间，避免高亮行被遮住。
    viewport.style.scrollPaddingTop = `${headingHeight}px`;
  }, [props.groups]);

  const reveal = (source: SlashMenuSource) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    props.onNavigateGroup(source);
    if (source === "skill") {
      viewport.scrollTop = 0;
      return;
    }
    const content = commandContentRef.current;
    if (!content) return;
    const headingHeight = commandHeadingRef.current?.offsetHeight ?? 0;
    const gap = Number.parseFloat(getComputedStyle(viewport).rowGap) || 0;
    viewport.scrollTop = content.offsetHeight + headingHeight + gap <= viewport.clientHeight
      ? viewport.scrollHeight
      : Math.max(0, content.offsetTop - headingHeight - gap);
  };

  const heading = (group: SlashMenuGroup) => {
    // 覆盖分组栏下方的列表间距，避免吸底时滚动内容从下边缘露出。
    return (
      <div ref={group.source === "command" ? commandHeadingRef : undefined} data-slash-group-heading=""
        className={`flex w-full shrink-0 items-center justify-between text-[14px] leading-[22px] text-[var(--mw-gray-2)] ${group.source === "command" ? "sticky top-0 bottom-0 z-10 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-inherit border-t border-[var(--mw-divider)] bg-dls-surface py-2 dark:bg-[var(--mw-dropdown-surface)]" : ""}`}>
        <button type="button" aria-controls={`${id}-${group.source}`} className="min-w-0 flex-1 text-left hover:bg-[var(--mw-hover)]"
          onClick={() => reveal(group.source)}>{group.label}</button>
      </div>
    );
  };
  const details = (group: SlashMenuGroup) => (
    <div id={`${id}-${group.source}`} ref={group.source === "command" ? commandContentRef : undefined}
      role="group" aria-label={group.label} className="grid min-w-0 shrink-0 gap-3">
      {group.items.map((item, index) => props.renderItem(item, group.startIndex + index))}
    </div>
  );

  return (
    <div className="flex max-h-80 flex-col gap-3 overflow-hidden rounded-[8px] bg-dls-surface p-4 shadow-[var(--mw-slash-menu-shadow)] dark:bg-[var(--mw-dropdown-surface)]"
      role="listbox" aria-label={t("composer.slash_menu")} onMouseDown={(event) => event.preventDefault()}>
      {props.groups.length ? <>
        {skillGroup ? heading(skillGroup) : null}
        <div ref={viewportRef} data-slash-scroll=""
          className="relative flex min-h-0 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain">
          {skillGroup ? details(skillGroup) : null}
          {commandGroup ? <>{heading(commandGroup)}{details(commandGroup)}</> : null}
        </div>
      </> : <div className="text-xs text-[var(--mw-gray-3)]">{props.empty}</div>}
    </div>
  );
}
