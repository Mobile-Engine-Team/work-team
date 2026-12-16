/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { TruncationTooltip } from "@/components/ui/truncation-tooltip";
import ExpandableText from "./expandable-text";
import {
  queryCaseContact,
  queryCaseDetail,
  querySkillDetail,
} from "../staff-api";
import type {
  AgentCaseDetail,
  AgentDetailSkillVo,
  CaseContact,
} from "./agent-case-types";
import type { EmployeeDetailTarget } from "./employee-detail-dialog";
import { getAvatarUrlForAgent } from "../utils";
import startIcon from "../assets/employeeMarket/star.png"
import phoneIcon from "../assets/employeeMarket/phone.png"
import houseIcon from "../assets/employeeMarket/house.png"
import headIcon from "../assets/employeeMarket/head.png"
import envelopeIcon from "../assets/employeeMarket/envelope.png"
import basicIcon1 from "../assets/employeeMarket/basic1.png"
import basicIcon2 from "../assets/employeeMarket/basic2.png"
import basicIcon3 from "../assets/employeeMarket/basic3.png"
import basicIcon4 from "../assets/employeeMarket/basic4.png"
import magicStickIcon from "../assets/employeeMarket/magic-stick.png"
import emptyIcon from "../assets/empty-icon.png";
import LoadingRing from "../components/loading-ring";

/** 核心成效（四宫格统计）。 */
interface AgentAchievements {
  /** 使用情况(人) */
  useCount: number;
  /** 工作任务(次) */
  taskCount: number;
  /** 累计减负(人天) */
  reliefDays: number;
  /** 对话(轮) */
  dialogueCount: number;
}

/** 联系人信息（接口缺失字段为 undefined，UI 显示 "--"）。 */
interface AgentContact {
  /** 产品负责人 */
  owner?: string;
  /** 邮箱 */
  email?: string;
  /** 出品方 */
  publisher?: string;
  /** 联系电话 */
  phone?: string;
}

/** 智能体详情（由详情接口 + 联系人接口数据派生）。 */
interface AgentDetail {
  /** 名称（详情接口的 caseName，target.name 未传时用作头部标题）。 */
  name: string;
  /** 头部标签（如「计划建设」）。 */
  tag: string;
  /** 简介。 */
  featureIntroduction: string;
  /** 面向岗位。 */
  targetPositions: string[];
  /** 覆盖场景。 */
  scenarios: string[];
  contact: AgentContact;
  achievements: AgentAchievements;
}

/** 后端逗号/顿号等分隔的字符串 → 列表；空则返回 null。 */
function splitList(value?: string): string[] | null {
  if (!value) return null;
  const items = value
    .split(/[,，;；、\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

/** 由详情接口 + 联系人接口数据派生详情，不依赖调用方的 agent 数据结构。 */
function buildAgentDetail(
  caseDetail: AgentCaseDetail | null,
  contact: CaseContact | null,
): AgentDetail {
  const scenarioNames =
    caseDetail?.agentCaseScenariosVoList
      ?.map((scenario) => scenario.name)
      .filter((name): name is string => Boolean(name)) ?? [];
  const scenarios =
    scenarioNames.length > 0 ? scenarioNames : splitList(caseDetail?.scenariosList) ?? [];
  return {
    name: caseDetail?.caseName || "",
    tag: caseDetail?.businessTypeName || "",
    featureIntroduction: caseDetail?.featureIntroduction || "",
    targetPositions: splitList(caseDetail?.positionList) ?? [],
    scenarios,
    contact: {
      owner: contact?.name,
      email: contact?.email,
      publisher: contact?.orgName,
      phone: contact?.phone,
    },
    achievements: {
      useCount: caseDetail?.userCount ?? 0,
      taskCount: caseDetail?.taskCount ?? 0,
      reliefDays: caseDetail?.sumSaving ?? 0,
      dialogueCount: caseDetail?.dialogCount ?? 0,
    },
  };
}

/** 详情操作按钮行为：null-不显示，order-立即订购，chat-开始对话。 */
type AgentDetailAction = "order" | "chat" | null;

/**
 * 详情操作按钮成立条件：
 * - 详情数据未加载（caseDetail 为空）时不显示（加载前两个按钮都不渲染）；
 * - 已订购 / 已拥有 → 开始对话；
 * - 否则仅当可订购（canOrder）且为领域案例（isDomain === true）才显示「立即订购」。
 */
function resolveDetailAction(caseDetail: AgentCaseDetail | null, target?: EmployeeDetailTarget): AgentDetailAction {
  if (!caseDetail) return null;
  if (caseDetail.isOrder || caseDetail.isCreateUser) return "chat";
  if (caseDetail.canOrder === true) return "order";
  return null;
}

type AgentDetailTab = "basic" | "skills" | "achievements";

const TABS: ReadonlyArray<readonly [AgentDetailTab, string]> = [
  ["basic", "基本信息"],
  ["achievements", "核心成效"],
  ["skills", "技能清单"],
];

export type AgentDetailV3BodyProps = {
  target: EmployeeDetailTarget;
  onClose: () => void;
  /** 订购/取消订购；resolve 为 true 表示订购成功，本组件据此直接更新本地状态刷新按钮。 */
  onOrder?: (target: EmployeeDetailTarget, type: 1 | 2) => Promise<boolean> | boolean;
  /** 开始对话。 */
  onStartChat?: (target: EmployeeDetailTarget) => void;
};

/**
 * 3.0 智能体详情主体（自包含：数据请求、头部、Tab、内容、底部操作都在内部）。
 * 只依赖最小编制的 target（id/name），展示数据全部由接口请求获得，
 * 故可被数据结构不同的多个页面复用。
 * 4.0 数智员工为下个版本需求，届时由 EmployeeDetailDialog 分发到新增主体组件。
 * 每次打开由外层重挂载触发重新请求；关闭时随 Dialog Portal 卸载自动清空数据。
 */
export function AgentDetailV3Body({
  target,
  onClose,
  onOrder,
  onStartChat,
}: AgentDetailV3BodyProps) {
  const [activeTab, setActiveTab] = useState<AgentDetailTab>("basic");
  const [caseDetail, setCaseDetail] = useState<AgentCaseDetail | null>(null);
  const [contact, setContact] = useState<CaseContact | null>(null);
  const [skills, setSkills] = useState<AgentDetailSkillVo[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [ordering, setOrdering] = useState(false);

  // 打开时请求数据（本组件挂载即代表一次打开）。
  useEffect(() => {
    let cancelled = false;
    setCaseDetail(null);
    setContact(null);
    setSkills([]);
    setLoading(true);
    void Promise.allSettled([
      queryCaseDetail(target.id),
      queryCaseContact(target.id),
      querySkillDetail({ agentId: target.id, pageNum: 1, pageSize: 500 }),
    ]).then(
      ([detailResult, contactResult, skillResult]) => {
        if (cancelled) return;
        if (detailResult.status === "fulfilled" && detailResult.value?.code === 200) {
          setCaseDetail(detailResult.value.data);
        }
        if (contactResult.status === "fulfilled" && contactResult.value?.code === 200) {
          setContact(contactResult.value.data);
        }
        if (skillResult.status === "fulfilled" && skillResult.value?.code === 200) {
          setSkills(skillResult.value.data ?? []);
        }
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target.id]);

  const detail = useMemo(() => buildAgentDetail(caseDetail, contact), [caseDetail, contact]);

  /** 开始对话：已传 onStartChat 时调用传入的函数并关闭弹窗；未传时在此预留兜底逻辑。 */
  const handleStartChat = () => {
    if (onStartChat) {
      onStartChat(target);
      onClose();
      return;
    }
    // TODO(2026-08-26): 未传 onStartChat 时的兜底逻辑预留位。
  };

  const handleAction = async () => {
    if (resolveDetailAction(caseDetail, target) === "order") {
      setOrdering(true);
      try {
        if (onOrder) {
          const ok = await onOrder(target, 1);
          if (ok) {
            // 订购成功后先本地置为已订购，再重查详情刷新「使用情况(人)」等统计字段；
            // 重查期间仅用到了详情数据的 tab（基本信息/核心成效）展示载入状态。
            setCaseDetail((prev) => (prev ? { ...prev, isOrder: true } : prev));
            setDetailLoading(true);
            try {
              const res = await queryCaseDetail(target.id);
              if (res?.code === 200 && res.data) {
                setCaseDetail(res.data);
              }
            } catch {
              // 重查失败静默，保留本地已订购状态
            } finally {
              setDetailLoading(false);
            }
          }
        }
      } finally {
        setOrdering(false);
      }
      return;
    }
    handleStartChat();
  };

  const detailAction = resolveDetailAction(caseDetail, target);

  // 初始加载 / 订购成功后重查详情期间，仅用到了详情数据的 tab（基本信息/核心成效）展示载入状态；
  // 技能清单不依赖详情接口，刷新期间仍直接渲染。
  const showDetailLoading = loading || (detailLoading && activeTab !== "skills");

  return (
    <>
      {/* 顶部：头像 + 标题 + 标签 + 关闭 */}
      <div className="flex items-center gap-5 px-6 pb-4 pt-5">
        <img
          src={getAvatarUrlForAgent(target.id)}
          alt=""
          className="size-15 shrink-0 rounded-[8px] object-cover"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="truncate text-[18px] leading-[26px] font-semibold text-[var(--staff-market-text-title)]">
            {target.name || detail.name}
          </p>
          <div className="flex items-center gap-[4px] flex-wrap">
            {detail.tag ? (
              <span className="shrink-0 rounded-[4px] bg-[var(--staff-market-tag-bg)] px-2 text-[12px] leading-[26px] text-[var(--staff-market-tag-text)]">
                {detail.tag}
              </span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-me-2 -mt-1 flex size-8 self-start shrink-0 items-center justify-center rounded-[6px] text-[#7c8085] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
          aria-label="关闭"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Tab 导航：基本信息 / 技能清单 / 核心成效 */}
      <div className="flex gap-8 border-b border-[var(--staff-market-dialog-divider)] w-[calc(100%-48px)] mx-auto mb-[2px]">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={cn(
              "relative -mb-px border-b-2 pb-2.5 text-[16px] leading-[24px] transition-colors",
              activeTab === key
                ? "border-[var(--mw-brand)] font-semibold text-[var(--mw-brand)]"
                : "border-transparent text-[var(--staff-market-tab-text)] hover:text-[var(--mw-text-title)]",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-10 [scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-4)]">
        {showDetailLoading ? (
          <div className="flex min-h-[160px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]">
              <LoadingRing>加载中…</LoadingRing>
          </div>
        ) : activeTab === "basic" ? (
          <BasicInfoPanel detail={detail} />
        ) : activeTab === "skills" ? (
          <SkillListPanel skills={skills} />
        ) : (
          <AchievementPanel achievements={detail.achievements} />
        )}
      </div>

      {/* 底部按钮：数据加载前不渲染；仅当可执行操作（订购/对话）时展示。 */}
      {detailAction ? (
        <div className="flex items-center justify-center px-6 pb-6 pt-2">
          <button
            type="button"
            onClick={() => void handleAction()}
            disabled={ordering}
            className={cn(
              "h-10 w-51.25 rounded-[6px] text-[15px] leading-[22px] text-white transition-colors",
              ordering
                ? "cursor-not-allowed bg-[var(--mw-brand-light)]"
                : "bg-[var(--mw-brand)] hover:bg-[var(--mw-brand-dark)]",
            )}
          >
            {ordering ? "处理中..." : detailAction === "order" ? "立即订购" : "开始对话"}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** 通用小节标题（加粗）。 */
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-4 text-[16px] leading-[24px] font-semibold text-[var(--staff-market-section-title)]">
      {children}
    </h3>
  );
}

/** 基本信息：简介 / 面向岗位 / 覆盖场景 / 联系人信息。 */
function BasicInfoPanel({ detail }: { detail: AgentDetail }) {
  return (
    <div className="flex flex-col gap-5">
      {/* 简介 */}
      <section>
        <SectionTitle>简介</SectionTitle>
        <ExpandableText
          text={detail.featureIntroduction}
          textClassName="text-[var(--staff-market-intro-text)] text-[14px] leading-[22px]"
        />
      </section>

      {/* 面向岗位 */}
      <section>
        <SectionTitle>面向岗位</SectionTitle>
        <div className="flex flex-wrap gap-2.5">
          {detail.targetPositions.map((position) => (
            <span
              key={position}
              className="rounded-[6px] bg-[var(--staff-market-tag-orange-bg)] px-2.5 text-[12px] leading-[28px] text-[var(--staff-market-tag-orange-text)]"
            >
              {position}
            </span>
          ))}
        </div>
      </section>

      {/* 覆盖场景 */}
      <section>
        <SectionTitle>覆盖场景</SectionTitle>
        <ul className="flex flex-col gap-2">
          {detail.scenarios.map((scenario) => (
            <li key={scenario} className="flex items-center gap-2 ">
              <img src={startIcon} alt="" className="w-[10px]" />
              <span className="text-[14px] leading-[24px] text-[var(--staff-market-text-content)]">{scenario}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* 联系人信息 */}
      <section>
        <SectionTitle>联系人信息</SectionTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
          <ContactItem label="产品负责人" value={detail.contact.owner} icon={headIcon} />
          <ContactItem label="出品方" value={detail.contact.publisher} icon={houseIcon} />
          <ContactItem label="邮箱" value={detail.contact.email} icon={envelopeIcon} />
          <ContactItem label="联系电话" value={detail.contact.phone} icon={phoneIcon} />
        </div>
      </section>
    </div>
  );
}

/** 联系人条目：图标 + label（灰）+ value（主题色）。 */
function ContactItem({
  label,
  value,
  icon,
}: {
  label: string;
  value?: string;
  icon?: string;
}) {
  return (
    <div className="flex items-center gap-[14px] h-[70px] rounded-[12px] px-4 border border-[var(--staff-market-contact-border)] bg-[var(--staff-market-contact-card-bg)]">
      <div className="flex items-center justify-center shrink-0 w-[40px] h-[40px] rounded-[50%]">
        {icon ? (
        <img src={icon} alt="" className="w-[20px]" />
      ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-[4px]">
        <span className="text-[12px] leading-[20px] text-[var(--staff-market-text-muted)]">{label}</span>
        <span title={value} className="truncate text-[14px] leading-[22px] text-[var(--staff-market-text-value)]">
          {value || "--"}
        </span>
      </div>
    </div>
  );
}

/** 技能清单：竖排卡片，hover 高亮。接口暂无技能数据时展示空态。 */
function SkillListPanel({ skills }: { skills: AgentDetailSkillVo[] }) {
  if (skills.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[160px]">
          <img src={emptyIcon} alt="" className="w-45" />
          <p className="mt-4 text-[16px] text-[var(--staff-market-text-title)]">暂无数据</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {skills.map((skill) => (
        <div
          key={skill.skillId ?? skill.skillName ?? skill.sort}
          className="flex items-start gap-3 rounded-[6px] border border-[var(--staff-market-skill-border)] bg-[var(--staff-market-card-bg)] p-4 transition-colors hover:border-[var(--staff-market-brand)] hover:bg-[var(--staff-market-skill-hover-bg)]"
        >
          <img src={magicStickIcon} alt="" className="mt-0.5 size-[13px] shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[16px] leading-[22px] font-semibold text-[var(--staff-market-text-body)]">
              {skill.skillName}
            </p>
            <TruncationTooltip
              text={skill.skillDesc ?? ""}
              lines={3}
              className="mt-2 wrap-break-word text-[14px] leading-[22px] text-[var(--staff-market-text-muted)]"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 核心成效：2×2 四色统计卡。 */
function AchievementPanel({ achievements }: { achievements: AgentAchievements }) {
  const items: Array<{
    label: string;
    value: number | undefined;
    bg: string;
    darkBg: string;
    icon: string;
  }> = [
    {
      label: "使用情况(人)",
      value: achievements.useCount,
      bg: "var(--staff-market-ach-use-bg)",
      darkBg: "var(--staff-market-ach-use-bg)",
      icon: basicIcon1,
    },
    {
      label: "工作任务(次)",
      value: achievements.taskCount,
      bg: "var(--staff-market-ach-task-bg)",
      darkBg: "var(--staff-market-ach-task-bg)",
      icon: basicIcon2,
    },
    {
      label: "累计减负(人天)",
      value: achievements.reliefDays,
      bg: "var(--staff-market-ach-relief-bg)",
      darkBg: "var(--staff-market-ach-relief-bg)",
      icon: basicIcon3,
    },
    {
      label: "对话(轮)",
      value: achievements.dialogueCount,
      bg: "var(--staff-market-ach-dialogue-bg)",
      darkBg: "var(--staff-market-ach-dialogue-bg)",
      icon: basicIcon4,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-6 pt-3.5">
      {items.map((item) => (
        <div
          key={item.label}
          className={cn(
            "flex items-center justify-between rounded-[8px] px-5 py-4 pb-5",
            "bg-[image:var(--ach-item-bg)] dark:bg-[image:var(--ach-item-bg-dark)]",
          )}
          style={
            {
              "--ach-item-bg": item.bg,
              "--ach-item-bg-dark": item.darkBg,
            } as React.CSSProperties
          }
        >
          <div className="flex flex-col gap-[22px]">
            <span className="text-[16px] leading-[24px] text-[var(--staff-market-text-muted)]">{item.label}</span>
            <span className="text-[28px] leading-[34px] text-[var(--staff-market-text-title)]">
              {item.value ?? 0}
            </span>
          </div>
          <img src={item.icon} alt="" className="h-[50px]" />
        </div>
      ))}
    </div>
  );
}