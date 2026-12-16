/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { X, ChevronRight, CircleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { TruncationTooltip } from "@/components/ui/truncation-tooltip";
import ExpandableText from "./expandable-text";
import { queryEmployee, queryEmployeeSkill } from "../staff-api";
import type { StaffEnvelope } from "../staff-http";
import type { AgentContact, AgentDetail, EmployeeSkillDetail } from "./agent-v4-types";
import type { EmployeeDetailTarget } from "./employee-detail-dialog";
import { getAvatarUrlForAgent } from "../utils";
import phoneIcon from "../assets/employeeMarket/phone.png";
import houseIcon from "../assets/employeeMarket/house.png";
import headIcon from "../assets/employeeMarket/head.png";
import envelopeIcon from "../assets/employeeMarket/envelope.png";
import magicStickIcon from "../assets/employeeMarket/magic-stick.png";
import emptyIcon from "../assets/empty-icon.png";
import LoadingRing from "../components/loading-ring";

/** 详情展示数据（由 {@link AgentDetail} 派生）。 */
interface AgentDetailView {
  /** 显示名称。 */
  name: string;
  /** 头部标签（领域名称）。 */
  tag: string;
  /** 简介。 */
  intro: string;
  /** 面向岗位。 */
  positions: string[];
  /** 使用示例。 */
  useExamples: string[];
  contact: AgentContact;
}

/** 面向岗位字符串（如 "一级名称/二级名称"）→ 标签列表；空则返回空数组。 */
function splitPositions(value?: string): string[] {
  if (!value) return [];
  return [value]
}

/** 由详情数据派生展示数据，不依赖调用方的 agent 数据结构。 */
function buildAgentDetailView(detail: AgentDetail | null, targetName?: string): AgentDetailView {
  return {
    name: detail?.agentChName || detail?.agentName || targetName || "",
    tag: detail?.businessTypeName || "",
    intro: detail?.agentDescription || "",
    positions: splitPositions(detail?.position),
    useExamples: detail?.useExample ?? [],
    contact: detail?.contact ?? { owner: "", publisher: "", email: "", phone: "" },
  };
}

/** 技能版本统一加 "V" 前缀（如 "1.2.3" → "V1.2.3"）。 */
function formatVersion(version: string | null): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  return /^v/i.test(trimmed) ? trimmed : `V${trimmed}`;
}

type AgentDetailTab = "basic" | "skills";

const TABS: ReadonlyArray<readonly [AgentDetailTab, string]> = [
  ["basic", "基本信息"],
  ["skills", "技能清单"],
];

/** 技能清单顶部下架提示文案（存在已下架技能时展示）。 */
const OFF_SHELF_WARNING_FALLBACK = "存在已下架技能，将无法被员工使用，建议移除并替换为可用技能";

export type AgentDetailV4BodyProps = {
  target: EmployeeDetailTarget;
  onClose: () => void;
  /** 召唤：交由宿主页触发该员工卡片的召唤；点击使用示例时携带示例内容。 */
  onSummon?: (target: EmployeeDetailTarget, example?: string) => void;
};

/**
 * 4.0 数智员工详情主体（自包含：数据请求、头部、Tab、内容、底部召唤都在内部）。
 * 只依赖最小编制的 target（id/name），展示数据由 `/employee/draft/detail`（详情）与
 * `/employee/created/skills/detail`（技能清单）返回，故可被数据结构不同的多个页面复用。
 * 每次打开由外层重挂载触发重新请求；关闭时随 Dialog Portal 卸载自动清空数据。
 */
export function AgentDetailV4Body({
  target,
  onClose,
  onSummon,
}: AgentDetailV4BodyProps) {
  const [activeTab, setActiveTab] = useState<AgentDetailTab>("basic");
  const [agentDetail, setAgentDetail] = useState<AgentDetail | null>(null);
  const [skills, setSkills] = useState<EmployeeSkillDetail[]>([]);
  const [skillsWarning, setSkillsWarning] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);

  // 打开时请求数据（本组件挂载即代表一次打开；reloadSeq 变化触发重试）。
  // 详情与技能列表并行请求，两者均返回后才结束加载；技能失败不影响详情展示。
  useEffect(() => {
    let cancelled = false;
    setAgentDetail(null);
    setSkills([]);
    setSkillsWarning("");
    setError(null);
    setLoading(true);
    const load = async () => {
      try {
        const [detailRes, skillsRes] = await Promise.all([
          queryEmployee({ agentId: target.id }),
          queryEmployeeSkill({agentId: target.id}).catch(() => null),
        ]);
        if (cancelled) return;
        const detailPayload = detailRes as StaffEnvelope<AgentDetail> | null;
        if (detailPayload?.code === 200 && detailPayload.data) {
          setAgentDetail(detailPayload.data);
        } else {
          setError(detailPayload?.message || detailPayload?.msg || "加载失败，请稍后重试");
        }
        const skillsPayload = skillsRes as StaffEnvelope<EmployeeSkillDetail[]> | null;
        if (skillsPayload?.code === 200) {
          setSkills(skillsPayload.data ?? []);
          setSkillsWarning(skillsPayload.msg ?? "");
        }
      } catch (err: unknown) {
        if (cancelled) return;
        setError(err instanceof Error && err.message ? err.message : "加载失败，请稍后重试");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [target.id, reloadSeq]);

  const detail = useMemo(
    () => buildAgentDetailView(agentDetail, target.name),
    [agentDetail, target.name],
  );

  /** 加载失败后重试：触发重新请求。 */
  const handleRetry = () => setReloadSeq((seq) => seq + 1);

  /** 召唤：通知宿主页触发该卡片召唤并关闭弹窗；点击使用示例时携带示例内容。 */
  const handleSummon = (example?: string) => {
    onSummon?.(target, example);
    onClose();
  };

  /** 内容区：加载态 / 失败态 / 基本信息 / 技能清单 依次判定。 */
  const renderContent = () => {
    if (loading) {
      return (
        <div className="flex min-h-[160px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]">
          <LoadingRing>加载中…</LoadingRing>
        </div>
      );
    }
    if (error) {
      return (
        <div className="flex min-h-[160px] flex-col items-center justify-center gap-3">
          <p className="text-[14px] text-[var(--staff-market-text-muted)]">{error}</p>
          <button
            type="button"
            onClick={handleRetry}
            className="h-8 min-w-20 rounded-[6px] bg-[var(--mw-brand)] px-4 text-[14px] leading-[20px] text-white transition-colors hover:bg-[var(--mw-brand-dark)]"
          >
            重试
          </button>
        </div>
      );
    }
    if (activeTab === "basic") {
      return <BasicInfoPanel detail={detail} onUseExample={handleSummon} />;
    }
    return <SkillListPanel skills={skills} warning={skillsWarning} />;
  };

  return (
    <div className="flex flex-col h-full bg-[var(--staff-detail-four-bg)]">
      {/* 顶部：头像 + 标题 + 标签 + 关闭 */}
      <div className="flex items-center gap-5 px-6 pb-4 pt-5">
        <img
          src={getAvatarUrlForAgent(target.id)}
          alt=""
          className="size-15 shrink-0 rounded-[8px] object-cover"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="truncate text-[18px] leading-[26px] font-semibold text-[var(--staff-market-text-title)]">
            {detail.name}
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
          className="-me-2 -mt-1 flex size-8 self-start shrink-0 items-center justify-center rounded-[6px] text-[var(--staff-detail-four-icon)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
          aria-label="关闭"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Tab 导航：基本信息 / 技能清单 */}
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
        {renderContent()}
      </div>

      {/* 底部召唤按钮 */}
    {
      detail?.intro && 
      <div className="flex items-center justify-center px-6 pb-6 pt-2">
        <button
          type="button"
          onClick={() => handleSummon()}
          disabled={loading || error !== null}
          className={cn(
            "flex items-center gap-2 justify-center h-10 w-fit min-w-51.25 px-4 rounded-[6px] text-[16px] leading-[22px] text-white transition-colors",
            loading || error !== null
              ? "cursor-not-allowed bg-[var(--staff-detail-four-btn-disabled-bg)] text-[var(--staff-detail-four-btn-disabled-text)]"
              : "bg-[var(--mw-brand)] hover:bg-[var(--mw-brand-dark)]",
          )}
        >
          立即召唤
        </button>
      </div>
    }
    </div>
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

/** 基本信息：简介 / 面向岗位 / 使用示例 / 联系人信息。 */
function BasicInfoPanel({
  detail,
  onUseExample,
}: {
  detail: AgentDetailView;
  /** 点击使用示例：携带示例内容触发召唤。 */
  onUseExample?: (example: string) => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      {/* 简介 */}
      <section>
        <SectionTitle>能力介绍</SectionTitle>
        <ExpandableText
          text={detail.intro}
          textClassName="text-[var(--staff-market-text-muted)] text-[14px] leading-[22px]"
        />
      </section>

      {/* 面向岗位 */}
      {detail.positions.length > 0 ? (
        <section>
          <SectionTitle>面向岗位</SectionTitle>
          <div className="flex flex-wrap gap-2.5">
            {detail.positions.map((position) => (
              <span
                key={position}
                className="rounded-[6px] bg-[var(--staff-market-tag-orange-bg)] px-2.5 text-[12px] leading-[28px] text-[var(--staff-market-tag-orange-text)]"
              >
                {position}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {/* 使用示例 */}
      {detail.useExamples.length > 0 ? (
        <section>
          <SectionTitle>使用示例</SectionTitle>
          <ul className="flex flex-col gap-2">
            {detail.useExamples.map((example, index) => (
              <TruncationTooltip
                key={index}
                text={example}
                trigger={
                  <li
                    onClick={() => onUseExample?.(example)}
                    className="flex h-[40px] items-center justify-between gap-1.5 rounded-[8px] cursor-pointer text-[14px] leading-[24px] text-[var(--staff-detail-four-content-text)] border border-[var(--staff-market-divider)] bg-[var(--staff-detail-four-card-bg)] px-3 transition-colors hover:border-[var(--staff-detail-four-row-hover-border)] hover:bg-[var(--staff-detail-four-row-hover-bg)] dark:hover:text-[#fff]"
                  />
                }
                trailing={
                  <ChevronRight className="size-4 shrink-0 text-[var(--staff-detail-four-icon)]" />
                }
              />
            ))}
          </ul>
        </section>
      ) : null}

      {/* 联系人信息 */}
      {/* <section>
        <SectionTitle>联系人信息</SectionTitle>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
          <ContactItem label="产品负责人" value={detail.contact.owner} icon={headIcon} />
          <ContactItem label="出品方" value={detail.contact.publisher} icon={houseIcon} />
          <ContactItem label="邮箱" value={detail.contact.email} icon={envelopeIcon} />
          <ContactItem label="联系电话" value={detail.contact.phone} icon={phoneIcon} />
        </div>
      </section> */}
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

/** 下架技能卡片的说明文案。 */
const OFF_SHELF_DESC_FALLBACK = "该技能已从平台下架，无法继续使用。建议移除并替换为可用技能";

/**
 * 技能清单：顶部下架提示 + 竖排卡片。存在已下架技能时展示顶部固定提示；
 * 卡片按 isExist 分流：isExist=2 展示下架样式（告警图标 + status 标签 + 固定下架文案）。
 */
function SkillListPanel({ skills, warning: warningText }: { skills: EmployeeSkillDetail[]; warning?: string }) {
  // 仅存在下架技能时展示顶部固定提示；文案优先接口 msg，缺省回退常量
  const hasOffShelf = skills.some((skill) => skill.isExist === 2);
  const warning = hasOffShelf ? warningText || OFF_SHELF_WARNING_FALLBACK : null;
  return (
    skills.length === 0 ? <SkillEmptyState /> :
    <div className="flex flex-col gap-4">
      {warning && <SkillWarningBanner message={warning} />}
      {skills.map((skill) =>
        skill.isExist === 2 ? (
          <OffShelfSkillCard key={skill.assetId} skill={skill} />
        ) : (
          <NormalSkillCard key={skill.assetId} skill={skill} />
        ),
      )}
    </div>
  );
}

/** 顶部下架提示条：告警图标 + 接口 msg。 */
function SkillWarningBanner({ message }: { message: string }) {
  return (
    <div className="flex items-center gap-2 rounded-[6px] bg-[#FFFAF2] px-6 py-3.25 dark:bg-[#3a3b3f]">
      <div className="flex justify-center items-center size-[20px] rounded-full bg-[#F8B02D] text-[#fff]">!</div>
      <p className="text-[14px] leading-[22px] text-[#121314] dark:text-[#F9FAFC]">{message}</p>
    </div>
  );
}

/** 技能清单空态。 */
function SkillEmptyState() {
  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[160px]">
      <img src={emptyIcon} alt="" className="w-45" />
      <p className="mt-4 text-[16px] text-[var(--staff-market-text-body)]">暂无数据</p>
    </div>
  );
}

/** 正常技能卡片：魔棒图标 + 描述，hover 高亮。 */
function NormalSkillCard({ skill }: { skill: EmployeeSkillDetail }) {
  return (
    <div className="group/skillitem flex items-start gap-2 rounded-[8px] border border-[var(--staff-market-divider)] bg-[var(--staff-detail-four-card-bg)] px-4 py-3.75 transition-colors hover:border-[var(--staff-detail-four-card-hover)] hover:bg-[var(--staff-detail-four-card-hover)]">
      <img src={magicStickIcon} alt="" className="mt-1.25 size-[13px] shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="flex-1 truncate max-w-fit text-[16px] leading-[22px] font-bold text-[var(--staff-market-text-body)] dark:group-hover/skillitem:text-[#F9FAFC]">
            <span title={skill.assetName || ''}>{skill.assetName}</span>
          </p>
          {skill.versionNo && (
            <span className="shrink-0 rounded-[4px] bg-[var(--staff-detail-four-version-bg)] px-2 py-0.5 text-[12px] leading-[20px] text-[var(--staff-detail-four-version-text)]">
              {formatVersion(skill.versionNo)}
            </span>
          )}
        </div>
        <TruncationTooltip
          text={skill.description}
          lines={3}
          className="mt-2 wrap-break-word text-[14px] leading-[22px] text-[var(--staff-market-text-muted)]"
        />
      </div>
    </div>
  );
}

/** 已下架技能卡片：告警图标 + status 标签 + 固定下架文案。 */
function OffShelfSkillCard({ skill }: { skill: EmployeeSkillDetail }) {
  return (
    <div className="group/skillitem rounded-[8px] border border-[#ffeed2] bg-[#FFFAF2] px-4 py-3.75 transition-colors dark:border-[#444548] dark:bg-[#3a3b3f]">
      <div className="flex items-center gap-2">
          <CircleAlert className="size-4 shrink-0 text-[#F8B02D]" />
          <p className="flex-1 truncate max-w-fit text-[16px] leading-[22px] font-bold text-[#383C40] dark:text-[#F9FAFC]">
            <span title={skill.assetName || ''}>{skill.assetName}</span>
          </p>
          {skill.versionNo && (
            <span className="shrink-0 rounded-[4px] bg-[#EEF4FF] px-2 py-0.5 text-[12px] leading-[20px] text-[#5B8FF9] dark:bg-[#3c4d6f] dark:text-[#5b8ff9]">
              {formatVersion(skill.versionNo)}
            </span>
          )}
            <span className="shrink-0 rounded-[4px] bg-[#FEF3E1] px-2 py-0.5 text-[12px] leading-[20px] text-[#F8B02D] dark:bg-[#5f4c3e]">
              {skill.status || '已下架'}
            </span>
        </div>
        <p className="mt-2 wrap-break-word text-[14px] leading-[22px] text-[#7C8085] dark:text-[#CAD0D6]">
          {skill.errorMsg || OFF_SHELF_DESC_FALLBACK}
        </p>
    </div>
  );
}
