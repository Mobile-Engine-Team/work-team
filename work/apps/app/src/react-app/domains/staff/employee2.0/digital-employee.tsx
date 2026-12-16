/** @jsxImportSource react */
import { useState, useEffect, useCallback, useRef, forwardRef, useImperativeHandle, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { MoreVertical, CirclePlay } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { StaffApiError } from "../staff-http";
import { getAvatarUrlForAgent } from "../utils";
import { ClampedText } from "@/react-app/domains/experts/workspace-ui";
import { formatMobileWorkError, resolveMobileWorkBoundaryError } from "../../shared/errors/mobilework-error";
import {
  getDigitalEmployCard,
  runEmployee,
  suspendEmployee,
  queryStaffDetail,
  manualTriggerStaff,
} from "../staff-api";
import guardImg from "../assets/digitalEmployee/guard.png";
import strategyImg from "../assets/digitalEmployee/strategy.png";
import strategyExpiredImg from "../assets/digitalEmployee/strategy-expired.png";
import noDataImg from "../assets/empty-icon.png";
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme";
import {
  WorkInput,
  DIALOG_CANCEL_BUTTON_CLASS,
  DIALOG_CONFIRM_BUTTON_CLASS,
  DIALOG_FOOTER_CLASS,
  DIALOG_SURFACE_CLASS,
  DIALOG_TITLE_CLASS,
} from "./workInput";
import type { WorkInputRow } from "./workInput";
import { staffThemeMap } from "../staff-theme-types";


interface WorkInputTarget {
  id: number;
  clientId: string;
  createBy?: number | string;
}

/** 执行器 code 状态码及对应状态（Vue: TRIGGERCODE） */
const TRIGGER_CODE: Record<number, string> = {
  403001: "执行器离线",
  403002: "执行器被禁用",
  403003: "授权已过期",
  403004: "执行器未激活",
  403005: "执行器繁忙",
  404001: "无使用权限",
  404002: "无使用权限",
  404003: "无可用执行器",
  404004: "执行器版本过低",
};

/** 走「状态提示弹窗」而非 toast 的执行器异常码（Vue: _manualTriggerStaff 里的 codeList） */
const TRIGGER_DIALOG_CODES = [
  403001, 404001, 403002, 403003, 403004, 403005, 404002, 404003, 404004,
];

/** 执行器繁忙：要额外展示排队数并允许强制启动 */
const CODE_ACTUATOR_BUSY = 403005;

/** 同上，但用于 triggerStaff —— 它本身是「忽略繁忙」的重放，不再处理繁忙码 */
const TRIGGER_DIALOG_CODES_IGNORE_BUSY = TRIGGER_DIALOG_CODES.filter(
  (code) => code !== CODE_ACTUATOR_BUSY,
);

/** 周列表 */
const WEEK_LIST = [
  { label: 2, name: "周一" },
  { label: 3, name: "周二" },
  { label: 4, name: "周三" },
  { label: 5, name: "周四" },
  { label: 6, name: "周五" },
  { label: 7, name: "周六" },
  { label: 1, name: "周日" },
];

/** 执行状态 → 颜色 class */
const STATUS_COLOR_MAP: Record<number, string> = {
  0: "blue",   // 运行中
  1: "yellow", // 任务就绪
  2: "green",  // 任务完成
  3: "grey",   // 任务暂停
  4: "red",    // 执行失败
  5: "grey",   // 已停止
  6: "blue",   // 人工介入
  7: "grey",   // 任务中断
  8: "blue",   // 任务创建
  9: "yellow", // 排队中
  10: "yellow", // 资源准备中
  11: "red",   // 下发超时
  12: "red",   // 执行超时
};

/** 员工状态筛选值：all=全部(不传参), running=运行中(2), idle=空闲(1) */
type EmployeeStatusFilter = "all" | "running" | "idle";

/** 数智员工数据 */
interface DigitalEmployeeItem {
  id: number;
  name: string;
  description: string;
  enable: number; // 0=冻结, 1/2=启动, -1=离职
  dutyType: number; // 0=无人值守, 1=有人值守
  politicType: number | null; // 策略类型
  politicExp: string | null; // 策略表达式
  politicInValid: boolean; // 策略是否过期
  runningTasks: number; // 运行中任务数
  lastTaskId: string | null; // 最后任务ID
  lastTaskStatus: number | null; // 最后任务状态
  lastTaskStatusName: string | null; // 最后任务状态名称
}

export interface DigitalEmployeeRef {
  search: (keyword: string) => void;
  /** 设置状态筛选（all=全部, running=运行中, idle=空闲） */
  setStatusFilter: (status: EmployeeStatusFilter) => void;
}

export const DigitalEmployee = forwardRef<DigitalEmployeeRef>(function DigitalEmployee(_, ref) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dataList, setDataList] = useState<DigitalEmployeeItem[]>([]);
  const [pageNum, setPageNum] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const keywordsRef = useRef("");
  const pageSize = 15;
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const [isDark, setIsDark] = useState(getResolvedThemeMode() === "dark");
  const [statusFilter, setStatusFilterInternal] = useState<EmployeeStatusFilter>("all");
  // =============工作输入=====================
  const [workInputOpen, setWorkInputOpen] = useState(false);
  const [workList, setWorkList] = useState<WorkInputRow[]>([]);
  const [workInputList, setWorkInputList] = useState<WorkInputRow[]>([]);
  const [workInputId, setWorkInputId] = useState<WorkInputTarget | null>(null);
  // =============手动触发状态提示=====================
  /** Vue: manualTriggerVisible / manualTriggerTittle / manualTriggerData / manualTriggerStatus */
  const [triggerTipOpen, setTriggerTipOpen] = useState(false);
  const [triggerTipTitle, setTriggerTipTitle] = useState("");
  const [triggerTipMessage, setTriggerTipMessage] = useState("");
  const [triggerTipStatus, setTriggerTipStatus] = useState<number | null>(null);
  /** Vue: startUp —— 「启动」按钮要重放的参数（带 ignoreBusy） */
  const [startUpParam, setStartUpParam] = useState<any>(null);

  const themeMode = useMemo(() => {
    return isDark ? staffThemeMap.dark : staffThemeMap.light;
  }, [isDark]);

  const manualTrigger = async (item: any) => {
    console.log("item===>", item);
    setWorkList([]);

    const param = { employeeId: item.id };
    const res: any = await queryStaffDetail(param);
    console.log(res);
    if (res.code == 202) {
      toast.error(res.msg || "查询异常!");
      return false;
    }
    const {data ={}} = res
    if (!data.paramsList || !data.paramsList.length) {
      console.log("111");
      void _manualTriggerStaff(param);
      return false;
    }

    setWorkInputId({
      id: item.id,
      clientId: item.clientId,
      createBy: item.createBy,
    });
    setWorkInputList([]);
    setWorkList(data.paramsList);

    // 过滤参数数组，只保留运行前替换（paramClass == 2）的参数
    const replaceList = (data.paramsList as WorkInputRow[]).filter(
      (row) => row.paramClass == 2,
    );

    // 每一项都从「未上传」开始（Vue: item.uploadFlag = false）
    replaceList.forEach((row) => {
      row.uploadFlag = false;
    });

    setWorkInputList(replaceList);
    console.log("workInputList***>", workInputList);
    if (replaceList.length != 0) {
      // 打开工作输入弹窗
      setWorkInputOpen(true);
    } else {
      console.log("333");
      void _manualTriggerStaff(param);
    }
  };

  /**
   * 手动触发数智员工（Vue: _manualTriggerStaff）。
   *
   * 与 Vue 的差异只在错误码的拿法：Vue 里 `manualTriggerStaff` 直接把信封返回，
   * 靠解构 `{ code, data, msg }` 走分支；这里的 `staffRequest` 对 code !== 200
   * 一律抛 `StaffApiError`，所以 403001/403005 这些执行器异常码要从 catch 里取。
   * 分支结果与 Vue 完全一致。
   */
  const _manualTriggerStaff = async (param: any) => {
    let code = 0;
    let msg = "";
    try {
      const res: any = await manualTriggerStaff(param);
      code = res?.code ?? 0;
      msg = res?.msg ?? "";
    } catch (error) {
      if (error instanceof StaffApiError) {
        code = error.code;
        msg = error.message;
      } else {
        toast.error(error instanceof Error ? error.message : "手动触发失败，请稍后重试");
        return;
      }
    }

    if (TRIGGER_DIALOG_CODES.includes(code)) {
      setTriggerTipTitle(TRIGGER_CODE[code] ?? "");
      setTriggerTipMessage(msg);
      setTriggerTipStatus(1);
      setTriggerTipOpen(true);
      // 如果执行器繁忙
      if (code === CODE_ACTUATOR_BUSY) {
        setTriggerTipStatus(4);
        // 忙碌直接启动的情况下，start 接口传 ignoreBusy = true
        // Vue 是就地改 param 再存进 startUp，这里不改入参、存副本
        setStartUpParam({ ...param, ignoreBusy: true });
      }
    } else if (code === 200) {
      toast.success("手动触发成功");
      // 执行手动触发后更新列表视图
      setPageNum(1);
      getDataList(1, false, keywordsRef.current, statusFilter);
    } else if (code === 202) {
      toast.error(msg || "获取数据异常");
    }
  };

  /** Vue: goStartUp —— 执行器繁忙时点「启动」，带 ignoreBusy 重放 */
  const goStartUp = () => {
    if (startUpParam) triggerStaff(startUpParam);
    setTriggerTipOpen(false);
  };

  /**
   * Vue: triggerStaff —— 与 _manualTriggerStaff 的区别是不含 403005 繁忙分支
   * （它本身就是「忽略繁忙」的重放，再弹繁忙提示会死循环）。
   */
  const triggerStaff = async (param: any) => {
    let code = 0;
    let msg = "";
    try {
      const res: any = await manualTriggerStaff(param);
      code = res?.code ?? 0;
      msg = res?.msg ?? "";
    } catch (error) {
      if (error instanceof StaffApiError) {
        code = error.code;
        msg = error.message;
      } else {
        toast.error(error instanceof Error ? error.message : "手动触发失败，请稍后重试");
        return;
      }
    }

    // Vue 这里的 codeList 不含 403005
    if (TRIGGER_DIALOG_CODES_IGNORE_BUSY.includes(code)) {
      setTriggerTipTitle(TRIGGER_CODE[code] ?? "");
      setTriggerTipMessage(msg);
      setTriggerTipStatus(1);
      setTriggerTipOpen(true);
    } else if (code === 200) {
      toast.success("手动触发成功");
      setPageNum(1);
      getDataList(1, false, keywordsRef.current, statusFilter);
    } else if (code === 202) {
      toast.error(msg || "获取数据异常");
    }
  };
  // ==========================================

  useEffect(() => {
    return subscribeToTheme(() => setIsDark(getResolvedThemeMode() === "dark"));
  }, []);

  /** 获取列表数据 */
  const getDataList = useCallback(async (page: number, append: boolean, keyword: string, status: EmployeeStatusFilter = "all") => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    try {
      const params: Record<string, unknown> = {
        name: keyword,
        pageNum: page,
        pageSize,
        isParty: true, // 是否不展示党建领域
      };
      // 全量语义统一为不传参，避免冗余条件叠加
      if (status !== "all") {
        params.digitalEmployeeStatus = status === "running" ? 2 : 1;
      }
      const res = await getDigitalEmployCard(params);
      if (res.code === 200) {
        const records = res.data || [];
        if (append) {
          setDataList((prev) => [...prev, ...records]);
        } else {
          setDataList(records);
        }
        setHasMore(records.length >= pageSize);
      }
    } catch (error) {
      toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(error, "httpRequestFailed", "staff")));
    } finally {
      setLoading(false);
      setLoadingMore(false);
      loadingMoreRef.current = false;
    }
  }, []);

  /** 暴露搜索方法给父组件 */
  useImperativeHandle(ref, () => ({
    search: (keyword: string) => {
      keywordsRef.current = keyword;
      setPageNum(1);
      getDataList(1, false, keyword, statusFilter);
    },
    setStatusFilter: (status: EmployeeStatusFilter) => {
      setStatusFilterInternal(status);
      setPageNum(1);
    },
  }), [getDataList, statusFilter]);

  /** 首次加载 */
  useEffect(() => {
    getDataList(1, false, keywordsRef.current, statusFilter);
  }, [getDataList, statusFilter]);

  /** 滚动到底部加载更多 */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleScroll = () => {
      const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
      if (isAtBottom && !loading && !loadingMore && hasMore && !loadingMoreRef.current) {
        loadingMoreRef.current = true;
        const nextPage = pageNum + 1;
        setPageNum(nextPage);
        getDataList(nextPage, true, keywordsRef.current, statusFilter);
      }
    };

    el.addEventListener("scroll", handleScroll);
    return () => el.removeEventListener("scroll", handleScroll);
  }, [loading, loadingMore, hasMore, pageNum, getDataList, statusFilter]);

  /** 启用 */
  const startEmployee = async (item: DigitalEmployeeItem) => {
    try {
      const res = await runEmployee({ employeeId: item.id, status: 1 });
      if (res.code === 200) {
        toast.success(res.data || "启用成功");
        setPageNum(1);
        getDataList(1, false, keywordsRef.current, statusFilter);
      } else {
        toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(res, "httpRequestFailed", "staff")));
      }
    } catch (error) {
      toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(error, "httpRequestFailed", "staff")));
    }
  };

  /** 冻结 */
  const freezeEmployee = async (item: DigitalEmployeeItem) => {
    try {
      const res = await runEmployee({ employeeId: item.id, status: 0 });
      if (res.code === 200) {
        toast.success(res.data || "冻结成功");
        setPageNum(1);
        getDataList(1, false, keywordsRef.current, statusFilter);
      }
    } catch (error) {
      toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(error, "httpRequestFailed", "staff")));
    }
  };

  /** 离职 */
  const dismissEmployee = async (item: DigitalEmployeeItem) => {
    try {
      const res = await suspendEmployee({ employeeId: item.id });
      if (res.code === 200) {
        toast.success(res.data || "离职成功");
        setPageNum(1);
        getDataList(1, false, keywordsRef.current, statusFilter);
      }
    } catch (error) {
      toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(error, "httpRequestFailed", "staff")));
    }
  };

  /** 手动触发 */
  // const manualTrigger = async (item: DigitalEmployeeItem) => { ... }

  /** 获取策略描述文本 */
  const getPoliticDesc = (item: DigitalEmployeeItem): string => {
    if (item.politicType == null) return "暂无策略";
    switch (item.politicType) {
      case 1:
        return "固定时间点(单次)";
      case 2:
        return `每${item.politicExp}分钟执行一次`;
      case 3:
        return `每${item.politicExp}小时执行一次`;
      case 4:
        return `每${item.politicExp}天执行一次`;
      case 6:
        return `每月${item.politicExp === "L" ? "最后一天" : item.politicExp}执行一次`;
      case 0:
        return `Cron表达式: ${item.politicExp}`;
      case 5: {
        // 周
        const weeks = item.politicExp?.split(",") || [];
        const weekNames = WEEK_LIST.filter((w) => weeks.includes(String(w.label)))
          .map((w) => w.name)
          .join("，");
        return `每${weekNames}执行一次`;
      }
      default:
        return "暂无策略";
    }
  };
  // 跳转任务列表：用 query 参数切换（iframe 渲染由 ExpertWorkspacePage 接管）
  const goEeid = (id: number) => {
    setSearchParams({ eeId: String(id) });
  };

  return (
    <div className="flex h-full flex-col">
      {/* 内容区 */}
      <div className="flex flex-1 flex-col overflow-hidden pb-4">
        <div ref={scrollRef} className="flex flex-1 flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {loading && !loadingMore ? (
            <div className="flex min-h-[160px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]">
              加载中...
            </div>
          ) : dataList.length > 0 ? (
            <div className="mw-staff-card-grid grid gap-4 pb-5">
              {dataList.map((item) => (
                <div
                  key={item.id}
                  className={`flex flex-col h-[188px] rounded-[8px] border p-[16px_16px_8px_16px] transition-shadow hover:shadow-[0px_5px_12px_0px_rgba(21,28,49,0.1)] border-[var(--staff-card-border)] [background:var(--staff-card-bg)] shadow-[var(--staff-card-box-shadow)] hover:border-[#1890FF]`}
                >
                  {/* 头部：头像 + 名称 + 更多操作 */}
                  <div className="mb-[4px] flex items-center justify-between">
                    <div className="flex min-w-0 flex-1 items-center">
                      <div className="mr-[15px] flex w-[50px] h-[50px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[transparent]">
                        <img className="w-full h-full" src={getAvatarUrlForAgent(item.id)} alt="" />
                      </div>
                      <ClampedText
                        lines={1}
                        className="min-w-0 flex-1 text-left text-[16px] font-bold leading-[24px] text-[var(--staff-card-title)]"
                        text={item.name}
                      />
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        openOnHover
                        render={
                          <button
                            type="button"
                            className="flex size-6 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)]"
                          >
                            <MoreVertical className="size-4" />
                          </button>
                        }
                      />
                      <DropdownMenuContent align="end" sideOffset={4} className="min-w-[90px] rounded-[4px] border-0" style={{ background: themeMode['--staff-card-dropdown-menu-bg'], boxShadow: "0px 2px 8px 0px rgba(0, 0, 0, 0.15)" }}>
                        {item.enable === 0 && (
                          <DropdownMenuItem
                            className="rounded-[4px] flex justify-center cursor-pointer w-full hover:!bg-[var(--item-bg-hover)]"
                            style={{
                              background: themeMode['--staff-card-dropdown-menu-item-bg'],
                              borderColor: themeMode['--staff-card-dropdown-menu-item-bg'],
                              '--item-bg-hover': themeMode['--staff-card-dropdown-menu-item-bg-hover'],
                            } as React.CSSProperties}
                            onClick={() => startEmployee(item)}
                          >
                            <span className="whitespace-nowrap" style={{ color: "#1890FF" }}>启用</span>
                          </DropdownMenuItem>
                        )}
                        {[1, 2].includes(item.enable) && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <DropdownMenuItem
                                  className="rounded-[4px] flex justify-center cursor-pointer w-full hover:!bg-[var(--item-bg-hover)]"
                                  style={{
                                    background: themeMode['--staff-card-dropdown-menu-item-bg'],
                                    borderColor: themeMode['--staff-card-dropdown-menu-item-bg'],
                                    '--item-bg-hover': themeMode['--staff-card-dropdown-menu-item-bg-hover'],
                                  } as React.CSSProperties}
                                  onClick={() => freezeEmployee(item)}
                                >
                                  <span className="whitespace-nowrap" style={{ color: "#1890FF" }}>冻结</span>
                                </DropdownMenuItem>
                              }
                            />
                            <TooltipContent side="right" sideOffset={10}>
                              <p>冻结后无法启动该数智员工</p>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        {[0, 1, 2].includes(item.enable) && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <DropdownMenuItem
                                  className="rounded-[4px] flex justify-center cursor-pointer w-full hover:!bg-[var(--item-bg-hover)]"
                                  style={{
                                    background: themeMode['--staff-card-dropdown-menu-item-bg'],
                                    borderColor: themeMode['--staff-card-dropdown-menu-item-bg'],
                                    '--item-bg-hover': themeMode['--staff-card-dropdown-menu-item-bg-hover'],
                                  } as React.CSSProperties}
                                  onClick={() => dismissEmployee(item)}
                                >
                                  <span className="whitespace-nowrap" style={{ color: "#E5616E" }}>离职</span>
                                </DropdownMenuItem>
                              }
                            />
                            <TooltipContent side="right" sideOffset={10}>
                              <p>永久弃用该数智员工</p>
                            </TooltipContent>
                          </Tooltip>
                          
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* 描述 */}
                  <ClampedText
                    lines={2}
                    className="mb-[8px] h-[40px] wrap-break-word text-left text-[12px] leading-[20px] text-[var(--mw-gray-2)]"
                    text={item.description}
                  />

                  {/* 状态信息 */}
                  <div className="mb-[8px] flex items-center pb-[8px] border-b-[1px] border-[var(--staff-card-divider)] overflow-hidden">
                    {/* 值守类型 */}
                    <div className="mr-4 flex shrink-0 items-center">
                      <img
                        className="mr-1 size-[18px]"
                        src={guardImg}
                        alt=""
                      />
                      <span className="truncate text-[12px] leading-5 text-[var(--staff-card-duty-text)]">
                        {item.dutyType === 0 ? "无人值守" : "有人值守"}
                      </span>
                    </div>
                    {/* 策略 */}
                    <div className="flex min-w-0 items-center">
                      <img
                        className="mr-1 size-[18px]"
                        src={item.politicInValid ? strategyExpiredImg : strategyImg}
                        alt=""
                      />
                      <span
                        className={`truncate text-[12px] leading-5 ${item.politicInValid ? "text-[#E5616E]" : "text-[var(--staff-card-task-text)]"}`}
                        title={item.politicExp ?? undefined}
                      >
                        {getPoliticDesc(item)}
                      </span>
                    </div>
                  </div>

                  {/* 底部：任务信息 + 启动按钮 */}
                  <div className="flex items-center justify-between">
                    <div onClick={()=>{goEeid(item.id)}} className="h-[26px] mr-2 flex flex-1 overflow-hidden cursor-pointer items-center justify-between rounded-md border text-[var(--staff-card-task-text)] border-[var(--staff-card-task-border)] bg-[var(--staff-card-task-bg)] px-2 py-1 transition-colors hover:text-[#1890FF] hover:border-[#1890FF] hover:bg-[var(--staff-card-task-bg-hover)]">
                      <div className="mr-1 flex min-w-0 flex-1 items-center">
                        <span className="flex shrink-0 items-center text-[12px] leading-[18px]">
                          <svg className="w-[12.4px] h-[10.7px] mr-[6px]" fill="none" version="1.1" width="12.40625" height="10.704345703125" viewBox="0 0 12.40625 10.704345703125">
                            <g>
                              <path d="M1.3038414,5.8463182515625Q1.1126834,5.8377132515625,0.97499353,5.7000231515625Q0.89438719,5.6194167515625,0.85802042,5.5204863515625L0.13489537,4.7845563515625Q0.00040179491,4.6525068515625,0,4.4636464515625Q-0.00040209293,4.2735137515625,0.13534364,4.1403827515625Q0.27108949,4.0072517515625,0.46117869,4.0113530515625Q0.64991093,4.0154247515625,0.77928805,4.1523399515625L0.92686123,4.3026394515625Q1.1686387,3.0529406515625,2.0023797,2.0120782515625Q3.1726294,0.5511106215625,4.9984746,0.1385531315625Q6.8243217,-0.2740042184375,8.5090332,0.5418736915625Q10.193741,1.3577501515625,11.002183,3.0460462515625Q11.092354,3.2326951515625,11.023551,3.4291453515625Q10.954747,3.6255950515625,10.767046,3.7155699515625Q10.579344,3.8055448515625,10.383103,3.7361416515625Q10.186865,3.6667394515625,10.097462,3.4787659515625Q9.5585632,2.3548321515625,8.4907112,1.6823919515625Q7.4230175,1.0100496515625,6.1767178,1.0100499515625Q4.3835373,1.0100501515625,3.1091502,2.2816915515625Q2.1307173,3.2580172515625,1.9012787,4.5417275515625L2.2415848,4.3611745515625Q2.4049547,4.2719264515625,2.585582,4.3261198515625Q2.7662091,4.3803129515625,2.8546138,4.5468897515625Q2.9430182,4.7134675515625,2.8866603,4.8934311515625Q2.8303022,5.0733952515625,2.6626761,5.1597933515625L1.7207158,5.6597561515625Q1.703581,5.6806201515625,1.6837838,5.7003779515625Q1.5369754,5.8468928515625,1.3295667,5.8468918515625Q1.3165861,5.8468918515625,1.3038414,5.8463182515625ZM5.0535746,0.3824847015625C3.0043492,0.8455155515625,1.4783354,2.5055334515625,1.1458614,4.5256853515625L1.1458504,4.5256743515625C1.4783016,2.5054917515625,3.0043266,0.8454419415625,5.0535746,0.3824059115625C7.3742609,-0.1419627084375,9.7491598,1.0081604515625,10.776701,3.1540184515625C10.790204,3.1819703515625,10.798071,3.2111833515625,10.80075,3.2403714515625C10.798057,3.2112100515625,10.790193,3.1820242515625,10.776701,3.1540970515625C9.7491598,1.0082392515625,7.3742609,-0.1418839084375,5.0535746,0.3824847015625ZM5.7419024,7.1988110515625L8.2421713,5.5486330515625L8.2422962,5.5489454515625C8.4519501,5.4105930515625,8.4519501,5.1029853515625,8.2422962,4.9646325515625L5.7420273,3.3144550515625C5.6345277,3.2435295515625,5.4967642,3.2373640515625,5.3833585,3.2984025515625C5.2699533,3.3594408515625,5.1992254,3.4778232515625,5.1992188,3.6066117515625L5.1992188,6.9066543515625C5.1992564,7.0354022515625,5.2699666,7.1537370515625,5.3833299,7.2147665515625C5.4966927,7.2757949515625,5.6344075,7.2696671515625,5.7419024,7.1988110515625ZM0.63429654,4.2911114515625L0.88553423,4.5469903515625L0.88565749,4.5461420515625L0.63507795,4.2909331515625C0.571307,4.2227506515625,0.47869137,4.1981167515625,0.39411354,4.2178244515625C0.47847953,4.1984472515625,0.57072175,4.2231388515625,0.63429654,4.2911114515625ZM2.5702653,4.9821963515625L1.8302437,5.3749656515625L1.830231,5.3752088515625L2.5710468,4.9820179515625C2.6955316,4.9178562515625,2.743603,4.7643523515625,2.6779513,4.6406469515625C2.623261,4.5375962515625,2.5072138,4.4883122515625,2.3989348,4.5135326515625C2.5069897,4.4887275515625,2.6226108,4.5380225515625,2.6771698,4.6408252515625C2.7428215,4.7645306515625,2.6947501,4.9180345515625,2.5702653,4.9821963515625ZM1.1109498,4.7765703515625L1.1110492,4.7756977515625L1.111057,4.7757058515625L1.1109576,4.7765784515625L1.1109498,4.7765703515625ZM9.9582615,9.1386661515625Q8.392374,10.7061793515625,6.1764984,10.7043513515625Q5.0089054,10.7045183515625,3.9779849,10.2347623515625Q3.6343448,10.0781763515625,3.3058906,9.8693780515625Q1.9919634,9.0341157515625,1.3314838,7.6242055515625Q1.2433002,7.4363222515625,1.3138605,7.2409410515625Q1.3844209,7.0455598515625,1.5724694,6.9572973515625Q1.7605203,6.8690352515625,1.9559016,6.9395956515625Q2.1512828,7.0101561515625,2.2395453,7.1982054515625Q2.7744341,8.3385877515625,3.8464346,9.0201873515625Q4.918334,9.7017221515625,6.1767159,9.7017211515625Q7.8285465,9.7017221515625,9.0632706,8.5987339515625Q10.028466,7.7365164515625,10.355482,6.5481905515625L10.290748,6.6012558515625Q10.127761,6.7318449515625,9.922843,6.7103924515625Q9.7179241,6.6889400515625,9.5872879,6.5296106515625Q9.4566526,6.3702836515625,9.4757767,6.1651349515625Q9.4948997,5.9599847515625,9.6527357,5.8275480515625L10.700649,4.9682078515625Q10.946053,4.7670221515625,11.232907,4.9026389515625Q11.462117,5.0110001515625,11.508348,5.2355308515625L12.293366,6.1620330515625Q12.479696,6.3819103515625,12.35864,6.6434822515625Q12.237585,6.9050559515625,11.949291,6.9053173515625Q11.766121,6.9054241515625,11.639607,6.7831630515625Q11.621534,6.7656970515625,11.604617,6.7457337515625L11.40638,6.5117602515625Q11.151526,7.7420973515625,10.325223,8.7366418515625Q10.15401,8.9427146515625,9.9582615,9.1386661515625ZM11.220811,5.2066221515625L11.221258,5.2071495515625C11.211509,5.1938691515625,11.20044,5.1815261515625,11.188183,5.1703252515625C11.188881,5.1709890515625,11.189576,5.1716575515625,11.190268,5.1723308515625C11.201511,5.1828403515625,11.211727,5.1943263515625,11.220811,5.2066221515625ZM9.8134308,6.0191397515625C9.7581787,6.0655002515625,9.7278452,6.1306200515625,9.7240191,6.1974349515625C9.7278214,6.1305918515625,9.7581568,6.0654396515625,9.8134308,6.0190610515625L10.566476,5.4015417515625L10.566483,5.4016156515625L9.8134308,6.0191397515625ZM11.9482,6.7052721515625C11.94432,6.7052745515625,11.94045,6.7051873515625,11.936592,6.7050113515625C11.940772,6.7052173515625,11.944967,6.7053198515625,11.949175,6.7053174515625C12.047072,6.7052288515625,12.136018,6.6483268515625,12.177135,6.5594825515625C12.218252,6.4706387515625,12.204064,6.3660068515625,12.140773,6.2913198515625L11.517177,5.5553078515625L11.517144,5.5563750515625L12.139797,6.2912750515625C12.203089,6.3659615515625,12.217277,6.4705934515625,12.176159,6.5594377515625C12.135043,6.6482815515625,12.046098,6.7051830515625,11.9482,6.7052721515625ZM1.678691,7.1836090515625C1.5878088,7.2262654515625,1.5343562,7.3163332515625,1.5339855,7.4104704515625C1.5343859,7.3163614515625,1.5878341,7.2263321515625,1.678691,7.1836876515625C1.8044348,7.1246695515625,1.9542143,7.1787610515625,2.0132334,7.3045053515625C2.767556,8.9127216515625,4.4019213,9.9518003515625,6.1767163,9.9518003515625C8.4118099,9.9518003515625,10.278865,8.3444461515625,10.68518,6.2237482515625C10.681026,6.2453846515625,10.676727,6.2669696515625,10.672278,6.2884998515625C10.240676,8.3770427515625,8.3889751,9.9517211515625,6.1767163,9.9517211515625C4.4019213,9.9517211515625,2.767556,8.9126424515625,2.0132334,7.3044266515625C1.9542143,7.1786823515625,1.8044348,7.1245908515625,1.678691,7.1836090515625Z" fillRule="evenodd" fill="currentColor"/>
                            </g>
                          </svg>
                          {/* {item.runningTasks} */}
                        </span>
                        {/* <span className="inline-block ml-1 mr-1 text-[12px] leading-none flex-nowrap mb-[2px]">|</span> */}
                        {item.lastTaskId && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span
                                  className="truncate text-[12px] leading-[18px]"
                                >
                                  {item.lastTaskId}
                                </span>
                              }
                            />
                            <TooltipContent
                              side="top"
                              sideOffset={6}
                              showArrow
                              onClick={(event) => event.stopPropagation()}
                            >
                              当前任务ID：{item.lastTaskId}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      {item.lastTaskStatusName ? (
                        <span
                          className="flex h-5 shrink-0 items-center justify-center whitespace-nowrap rounded-[4px] px-2 text-[12px] leading-[18px]"
                          style={getTaskStatusStyle(item.lastTaskStatus, isDark)}
                        >
                          {item.lastTaskStatusName}
                        </span>
                      ) : (
                        <span className="flex h-5 shrink-0 items-center justify-center whitespace-nowrap rounded-[4px] bg-[rgba(139,143,146,0.102)] px-2 text-[12px] leading-[18px] text-[#8B8F92]">
                          未执行
                        </span>
                      )}
                    </div>

                    {/* 启动按钮 */}
                    {[1, 2].includes(item.enable) ? (
                      <Button
                        size="sm"
                        className="h-[26px] w-[66px] rounded-[4px] bg-[#1890FF] text-[12px] text-white hover:bg-[#1890FF]/80"
                        onClick={() => void manualTrigger(item)}
                      >
                        <CirclePlay className="mr-1 size-3" />
                        启动
                      </Button>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="sm"
                              className="h-[26px] w-[66px] rounded-[4px] text-[12px] !cursor-not-allowed bg-[var(--staff-card-btn-disabled-bg)] text-[var(--staff-card-btn-disabled-text)] border-[var(--staff-card-btn-disabled-border)] hover:bg-[var(--staff-card-btn-disabled-bg)] hover:text-[var(--staff-card-btn-disabled-text)] hover:border-[var(--staff-card-btn-disabled-border)]"
                            >
                              <CirclePlay className="mr-1 size-3" />
                              启动
                            </Button>
                          }
                        />
                        <TooltipContent side="top" sideOffset={10}>
                          <p>该员工已冻结，请先启用</p>
                        </TooltipContent>
                      </Tooltip>

                      
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : !loading ? (
            <div className="flex flex-1 flex-col items-center justify-center">
              <img
                className="mb-8 h-[152px] w-[192px]"
                src={noDataImg}
                alt=""
              />
              <p className="text-[14px] text-[var(--staff-card-text)]">暂无数据</p>
            </div>
          ) : null}

          {/* 滚动加载状态 */}
          {dataList.length > 0 && !loading && (
            <div className="flex justify-center py-4">
              {loadingMore ? (
                <span className="text-[12px] text-[#AAAEB2]">加载中...</span>
              ) : hasMore ? (
                <span className="text-[12px] text-[#AAAEB2]">下滑加载更多</span>
              ) : (
                <span className="text-[12px] text-[#AAAEB2]">已经到底了~</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 弹窗部分 - 先注释掉 */}
      <WorkInput
        open={workInputOpen}
        onOpenChange={setWorkInputOpen}
        workInputList={workInputList}
        employeeId={workInputId?.id ?? 0}
        pageState="start"
        onSubmit={(param) => {
          // Vue: manualTriggerBtn 里 param 组装好后交给 _manualTriggerStaff，
          // 再 workInputRef.handleClose() 关弹窗。
          console.log("param===>", param);
          void _manualTriggerStaff(param);
          setWorkInputOpen(false);
        }}
      />
      {/* 手动触发状态提示（Vue: el-dialog.manualTriggerDialog） */}
      <Dialog open={triggerTipOpen} onOpenChange={setTriggerTipOpen}>
        <DialogContent
          className={cn(
            DIALOG_SURFACE_CLASS,
            "w-[calc(100%-4rem)] max-w-[480px]"
          )}
        >
          <DialogHeader>
            <DialogTitle className={cn(DIALOG_TITLE_CLASS, "text-[18px]")}>
              {triggerTipTitle}
            </DialogTitle>
          </DialogHeader>
          {triggerTipStatus === 1 || triggerTipStatus === 4 ? (
            <span className="text-[14px] text-[var(--mw-gray-2)]">
              {triggerTipMessage}
            </span>
          ) : null}
          <DialogFooter className={DIALOG_FOOTER_CLASS}>
            <Button
              variant="outline"
              className={DIALOG_CANCEL_BUTTON_CLASS}
              onClick={() => setTriggerTipOpen(false)}
            >
              取 消
            </Button>
            {triggerTipStatus === 4 ? (
              <Button className={DIALOG_CONFIRM_BUTTON_CLASS} onClick={goStartUp}>
                启动
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
});

/** 获取任务状态样式 */
function getTaskStatusStyle(status: number | null, isDark?: boolean): React.CSSProperties {
  const theme = isDark ? staffThemeMap.dark : staffThemeMap.light;
  const color = status === null || status === undefined ? "grey" : STATUS_COLOR_MAP[status] ?? "grey";
  switch (color) {
    case "green":
      return {
        border: `1px solid ${theme["--staff-card-status-tag-bg-1"]}`,
        background: theme["--staff-card-status-tag-bg-1"],
        color: theme["--staff-card-status-tag-text-1"],
      };
    case "blue":
      return {
        border: `1px solid ${theme["--staff-card-status-tag-bg-5"]}`,
        background: theme["--staff-card-status-tag-bg-5"],
        color: theme["--staff-card-status-tag-text-5"],
      };
    case "red":
      return {
        border: `1px solid ${theme["--staff-card-status-tag-bg-3"]}`,
        background: theme["--staff-card-status-tag-bg-3"],
        color: theme["--staff-card-status-tag-text-3"],
      };
    case "yellow":
      return {
        border: `1px solid ${theme["--staff-card-status-tag-bg-4"]}`,
        background: theme["--staff-card-status-tag-bg-4"],
        color: theme["--staff-card-status-tag-text-4"],
      };
    case "grey":
    default:
      return {
        border: `1px solid ${theme["--staff-card-status-tag-bg"]}`,
        background: theme["--staff-card-status-tag-bg"],
        color: theme["--staff-card-status-tag-text"],
      };
  }
}

// ==================== 弹窗组件（先注释掉） ====================

// function WorkInput() {
//   return null;
// }
//
// function ManualTriggerDialog() {
//   return null;
// }
