/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { MoreVertical } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { t } from "@/i18n";
import { ClampedText } from "@/react-app/domains/experts/workspace-ui";
import { getAvatarUrlForAgent } from "./utils";
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme";

import type { StaffMember } from "./staff-types";
import { staffThemeMap } from "./staff-theme-types";

/** 状态数字 → 文案 + 颜色。对齐 legacy robotList 的 status 枚举：1=在线 2=已下架 3=已删除 4=无权限。 */
function metaForStatus(status: number, isDark?: boolean): { label: string; bg: string; fg: string } {
  const theme = isDark ? staffThemeMap.dark : staffThemeMap.light;
  switch (status) {
    case 1:
      return { label: "在线", bg: theme["--staff-card-status-tag-bg-1"], fg: theme["--staff-card-status-tag-text-1"] };
    case 2:
      return { label: "已下架", bg: theme["--staff-card-status-tag-bg-2"], fg: theme["--staff-card-status-tag-text-2"] };
    case 3:
      return { label: "已删除", bg: theme["--staff-card-status-tag-bg-3"], fg: theme["--staff-card-status-tag-text-3"] };
    case 4:
      return { label: "无权限", bg: theme["--staff-card-status-tag-bg-4"], fg: theme["--staff-card-status-tag-text-4"] };
    default:
      return { label: "未知", bg: theme["--staff-card-status-tag-bg"], fg: theme["--staff-card-status-tag-text"] };
  }
}

function StatusBadge({ status, isDark }: { status: number, isDark?: boolean }) {
  const s = metaForStatus(status, isDark);
  return (
    <span
      className="inline-flex shrink-0 min-w-[40px] h-[24px] items-center rounded-[4px] py-[3px] px-[8px] text-[12px] leading-[18px] whitespace-nowrap"
      style={{ background: s.bg, color: s.fg }}
    >
      {s.label}
    </span>
  );
}

export interface StaffCardProps {
  members: StaffMember[];
  loadingMore?: boolean;
  hasMore?: boolean;
  onChat?: (member: StaffMember) => void;
  onEdit?: (member: StaffMember) => void;
  onDelete?: (member: StaffMember) => void;
  /** 点击卡片打开员工详情。 */
  onDetail?: (member: StaffMember) => void;
}

/**
 * 数智员工卡片网格。视觉复刻 legacy robotList `saas智能体数智员工` 分支：
 * 列数由共用的 mw-staff-card-grid 控制，每张卡片分上下两区——
 * 上区：头像 + 名称/状态 + 右上角「更多」(编辑/删除)；下区：简介 + 主操作按钮。
 */
export function StaffCard({ members, loadingMore, hasMore, onChat, onEdit, onDelete, onDetail }: StaffCardProps) {
  const [isDark, setIsDark] = useState(getResolvedThemeMode() === "dark");

  const themeMode = useMemo(() => {
    return isDark ? staffThemeMap.dark : staffThemeMap.light;
  }, [isDark]);

  useEffect(() => {
    return subscribeToTheme(() => setIsDark(getResolvedThemeMode() === "dark"));
  }, []);

  if (members.length === 0) {
    return (
      <div className="flex min-h-[320px] w-full flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
        <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
          {t("staff.empty.default")}
        </p>
      </div>
    );
  }

  return (
    <div className="mw-staff-card-grid grid gap-4 pb-5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {members.map((m) => {
        return (
          <div
            key={m.agentId}
            onClick={() => onDetail?.(m)}
            className="group h-auto rounded-[8px] transition-shadow duration-200 hover:[box-shadow:0px_5px_12px_0px_rgba(21,28,49,0.1)] cursor-pointer"
          >
            <div
              className={`rounded-[8px] border h-[156px] p-[16px_16px_12px_16px] text-center border-[var(--staff-card-item-border)] [background:var(--staff-card-bg)] shadow-[var(--staff-card-box-shadow)] hover:border-[#1890FF]`}
            >
              {/* 上区：头像 + 名称/状态 + 更多 */}
              <div>
                <div className="flex">
                  <div className="mr-[15px] flex w-[50px] h-[50px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[transparent]">
                    <img className="w-full h-full" src={m?.avatarIcon ?? getAvatarUrlForAgent(m.agentId)} alt="" />
                  </div>
                  <div className="flex min-w-0 flex-1 items-start justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 text-left">
                        <ClampedText
                          lines={1}
                          className="min-w-0 text-left text-[16px] font-bold leading-6 text-[var(--staff-card-title)]"
                          text={m.agentName ?? ""}
                        />
                        <StatusBadge status={m.status} isDark={isDark} />
                      </div>
                      <p
                        className="mt-[4px] line-clamp-1 text-left text-[12px] leading-[18px] text-[var(--staff-card-gray)]"
                        title={m.createUserName}
                      >
                        {m.createUserName}
                      </p>
                    </div>

                    {
                      <div className="relative ml-1 shrink-0">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            openOnHover
                            render={
                              <button
                                type="button"
                                onClick={(e) => e.stopPropagation()}
                                className="flex size-6 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)]"
                                aria-label={t("staff.action.more")}
                              >
                                <MoreVertical className="size-4" />
                              </button>
                            }
                          />
                          <DropdownMenuContent
                            align="end"
                            sideOffset={4}
                            onClick={(e) => e.stopPropagation()}
                            className="min-w-[90px] rounded-[4px] border-0"
                            style={{
                              background: themeMode['--staff-card-dropdown-menu-bg'],
                              boxShadow: "0px 2px 8px 0px rgba(0, 0, 0, 0.15)"
                            }}>
                            {m.status === 4 && m.ownerDetail && (
                              <Popover>
                                <PopoverTrigger openOnHover>
                                  <DropdownMenuItem
                                    className="rounded-[4px] flex justify-center cursor-pointer w-full hover:!bg-[var(--item-bg-hover)]"
                                    style={{
                                      background: themeMode['--staff-card-dropdown-menu-item-bg'],
                                      borderColor: themeMode['--staff-card-dropdown-menu-item-bg'],
                                      '--item-bg-hover': themeMode['--staff-card-dropdown-menu-item-bg-hover'],
                                    } as React.CSSProperties}
                                  >
                                    <span className="whitespace-nowrap" style={{ color: "#1890FF" }}>申请权限</span>
                                  </DropdownMenuItem>
                                </PopoverTrigger>
                                <PopoverContent
                                  side="top"
                                  align="end"
                                  sideOffset={6}
                                  className="max-w-[298px] rounded-[8px] border-0 bg-[var(--popover-bg)] p-3 text-[13px] leading-[20px] text-[#383C40] shadow-lg"
                                  style={{ 
                                    boxShadow: "0px 2px 8px 0px rgba(0, 0, 0, 0.15)",
                                    '--popover-bg': themeMode['--staff-card-dropdown-menu-bg'],
                                    '--popover-title': themeMode['--staff-popover-title'],
                                    '--popover-content': themeMode['--staff-card-text'],
                                  }}
                                >
                                  <div>
                                    <div className="text-[14px] leading-[22px] text-[var(--popover-title)] mb-[8px]">请联系创建人授权：</div>
                                    <div className="text-[14px] leading-[22px] text-[var(--popover-content)] break-all">{m.ownerDetail || ''}</div>
                                  </div>
                                </PopoverContent>
                              </Popover>
                            )}
                            <DropdownMenuItem
                              className="rounded-[4px] flex justify-center cursor-pointer hover:!bg-[var(--item-bg-hover)]"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDelete?.(m);
                              }}
                              style={{
                                '--item-bg-hover': themeMode['--staff-card-dropdown-menu-item-bg-hover'],
                              } as React.CSSProperties}
                            >
                              <span style={{ color: "#E5616E" }}>移除</span>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    }
                  </div>

                  
                </div>
                <ClampedText
                  lines={2}
                  className="mt-[4px] h-[40px] shrink-0 text-left text-[12px] leading-[20px] text-[var(--mw-gray-2)] break-all"
                  text={m.agentDesc ?? ""}
                />
              </div>
              

              {/* 下区：操作按钮 */}
              <div className="mt-[6px]">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onChat?.(m);
                    }}
                    className="h-[26px] rounded bg-[var(--staff-card-btn-bg)] px-2 text-[14px] leading-[18px] text-[var(--staff-card-btn-text)] opacity-0 group-hover:opacity-100 transition-opacity duration-200 hover:bg-(--staff-card-btn-bg)/80"
                  >
                    {m.status === 1
                      ? 
                      <span className="flex items-center">
                        {/* <svg className="w-[14px] h-[14px] mr-[8px]" xmlns="http://www.w3.org/2000/svg" fill="none" version="1.1" width="14" height="14" viewBox="0 0 14 14">
                          <path d="M4.0582063,9.187499500000001C4.0582063,9.187499500000001,11.375,9.187499500000001,11.375,9.187499500000001C11.375,9.187499500000001,11.375,3.49999994,11.375,3.49999994C11.375,3.49999994,2.625,3.49999994,2.625,3.49999994C2.625,3.49999994,2.625,10.3818383,2.625,10.3818383C2.625,10.3818383,4.0582063,9.187499500000001,4.0582063,9.187499500000001ZM2.1805479500000002,11.8912096C2.0095746500000002,12.0336866,1.75,11.9121084,1.75,11.6895514C1.75,11.6895514,1.75,3.4999997,1.75,3.4999997C1.75,3.01675057,2.14175087,2.625,2.625,2.625C2.625,2.625,11.375,2.625,11.375,2.625C11.85825,2.625,12.25,3.01675084,12.25,3.49999994C12.25,3.49999994,12.25,9.187499500000001,12.25,9.187499500000001C12.25,9.6707492,11.85825,10.062499500000001,11.375,10.062499500000001C11.375,10.062499500000001,4.375,10.062499500000001,4.375,10.062499500000001C4.375,10.062499500000001,2.1805479500000002,11.8912096,2.1805479500000002,11.8912096Z" fill="currentColor" />
                        </svg> */}
                        {t("staff.action.start_chat")}
                      </span> 
                      : 
                      <span className="flex items-center">
                        <svg className="w-[14px] h-[14px] mr-[8px]" xmlns="http://www.w3.org/2000/svg" fill="none" version="1.1" width="14" height="14" viewBox="0 0 14 14">
                          <path d="M7,14C10.865993,14,14,10.865993,14,7C14,3.1340067,10.865993,0,7,0C3.1340067,0,0,3.1340067,0,7C0,10.865993,3.1340067,14,7,14ZM7,1C10.313708,1,13,3.6862915,13,7C13,10.313708,10.313708,13,7,13C3.6862915,13,1,10.313708,1,7C1,3.6862915,3.6862915,1,7,1ZM6.5,7.3889246L6.5,3L7.5,3L7.5,6.9747114L9.7073517,9.2928925L9.0002441,10L6.5,7.3889246Z" fillRule="evenodd" fill="currentColor" />
                        </svg>
                        {t("staff.action.view_history")}
                      </span>
                    }
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })}
      {(loadingMore || (!hasMore && members.length > 0)) && (
        <div className="col-span-full flex items-center justify-center py-4 text-[12px] text-[#AAAEB2]">
          {loadingMore ? "下滑加载更多" : "已经到底了~"}
        </div>
      )}
    </div>
  );
}
