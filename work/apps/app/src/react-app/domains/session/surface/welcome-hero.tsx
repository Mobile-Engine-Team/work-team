/** @jsxImportSource react */
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { WelcomeActionsScroller } from "./welcome-actions-scroller";
import { useAccountId } from "../../auth/auth-provider";
import {
  engineInstallSkillPackage,
  listPresetExperts,
  listPresetTeams,
  resolveEnvAssetId,
} from "../../auth/mobilework-client";
import { clearActiveLeadAgent, consumePendingExpertPreset, selectExpertPreset } from "../../experts/expert-handoff";
import { notifySkillRegistryChanged } from "../../shared/skill-registry-events";
import { ensureSkillsEnabledInRegistry } from "../../shared/prepare-send-skills";
import { applyPendingSkillsNow } from "../../shared/apply-pending-skills";
import { PendingConfigBadge } from "../../shared/pending-config-badge";
import { PENDING_ITEM_BLOCKED_CLASS } from "../../shared/pending-config-selectable";
import { isPendingSkill, useSkillApplicationState } from "../../shared/skill-application-query";
import { globalSkillApplicationClient } from "../../shared/skill-application-client";
import { resolveActiveWorkspaceRoot } from "../../shared/use-workspace-root";
import {
  WELCOME_HERO_MARK_SRC,
  WELCOME_HERO_TITLE,
} from "../../../shell/brand";
import {
  WELCOME_SCENES,
  type WelcomeAction,
  type WelcomeIcon,
  type WelcomeScene,
} from "./welcome-presets";

/** Lucide 图标直接渲染；PNG 资源用 currentColor mask 着色，颜色随文字状态变化。 */
function WelcomeIconGlyph({
  icon,
  className,
  size = 16,
}: {
  icon: WelcomeIcon;
  className?: string;
  size?: number;
}) {
  if (typeof icon === "string") {
    return (
      <span
        aria-hidden="true"
        className={cn("shrink-0 bg-current", className)}
        style={{
          width: size,
          height: size,
          maskImage: `url(${icon})`,
          maskPosition: "center",
          maskRepeat: "no-repeat",
          maskSize: "contain",
          WebkitMaskImage: `url(${icon})`,
          WebkitMaskPosition: "center",
          WebkitMaskRepeat: "no-repeat",
          WebkitMaskSize: "contain",
        }}
      />
    );
  }
  const Icon = icon;
  return <Icon size={size} strokeWidth={1.6} className={className} />;
}

/** 首页欢迎标直接使用完整设计资产，避免叠加旧底色或裁剪图形。 */
function WelcomeHeroMark() {
  return (
    <img
      src={WELCOME_HERO_MARK_SRC}
      alt=""
      aria-hidden
      className="size-14 shrink-0 object-contain"
      decoding="async"
      draggable={false}
    />
  );
}

/**
 * 快捷胶囊 — MasterGo 435:30448：高 32、圆角 10、描边 Gray7、字 14/Gray2。
 * 文案与 onClick 仍来自 `WELCOME_SCENES` 原数据。
 */
function HeroChip({
  icon,
  label,
  onClick,
  selected = false,
  pending = false,
  onApplyPending,
}: {
  icon: WelcomeAction["icon"];
  label: string;
  onClick: () => void;
  /** 当前已填入会话框的胶囊。深色选中底与 hover 同色。 */
  selected?: boolean;
  /** 该胶囊引用的技能里有未生效的（判据见 shared/skill-application-query.ts）。 */
  pending?: boolean;
  onApplyPending?: () => void | Promise<void>;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-pressed={selected}
      aria-disabled={pending || undefined}
      onClick={() => {
        // 未生效 = 不可选择（胶囊引用的技能还没在引擎里）：见 shared/pending-config-selectable.ts。
        // 徽标里的「立即生效」仍可用，用户不必先去别处改配置。
        if (pending) return;
        onClick();
      }}
      className={cn(
        "group flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[10px] border px-4 text-[14px] leading-[22px] transition-colors",
        "border-[color:var(--mw-welcome-chip-border)] bg-[var(--mw-welcome-chip-bg)] text-[color:var(--mw-welcome-chip-fg)]",
        "hover:border-[color:var(--mw-welcome-chip-hover-border)] hover:bg-[color:var(--mw-welcome-chip-hover-bg)] hover:text-[color:var(--mw-welcome-chip-hover-fg)]",
        selected &&
          "dark:border-[color:var(--mw-welcome-chip-hover-border)] dark:bg-[color:var(--mw-welcome-chip-hover-bg)] dark:text-[color:var(--mw-welcome-chip-hover-fg)]",
        pending && PENDING_ITEM_BLOCKED_CLASS,
      )}
    >
      <WelcomeIconGlyph
        icon={icon}
        className={cn(
          "text-[color:var(--mw-welcome-chip-fg)] transition-colors group-hover:text-[color:var(--mw-welcome-chip-hover-fg)]",
          selected && "dark:text-[color:var(--mw-welcome-chip-hover-fg)]",
        )}
      />
      {label}
      {pending ? <PendingConfigBadge kind="skill" onApplyNow={onApplyPending} /> : null}
    </button>
  );
}

/**
 * MobileWork welcome hero — 新建任务首页右侧主区（标题 / 分类 Tab / 快捷胶囊）。
 * 布局与背景对齐 MasterGo 435:30447 组；场景与胶囊数据仍用 `WELCOME_SCENES`。
 */
export function WelcomeHero({
  onPickPrompt,
  onSelectAgent,
  footer,
  className,
  actionsMaxWidth,
}: {
  /** `skills` (when set) are built-in skill ids to select alongside the prompt. */
  onPickPrompt: (prompt: string, skills?: string[], files?: File[]) => void;
  /** 与 composer 浮层召唤对齐：立刻把 draft selectedAgent 设为团长，工具栏才能点亮。 */
  onSelectAgent?: (agentId: string | null) => void;
  footer?: ReactNode;
  className?: string;
  /** 新任务页为输入框上方的机器人预留空间。 */
  actionsMaxWidth?: string;
}) {
  const accountId = useAccountId();
  // 胶囊引用的技能是否未生效：全局状态，无需工作区维度（见 shared/skill-application-query.ts）。
  const { pendingSkillIds } = useSkillApplicationState({ client: globalSkillApplicationClient });
  const [sceneKey, setSceneKey] = useState(WELCOME_SCENES[0]?.key ?? "office");
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const scene = WELCOME_SCENES.find((s) => s.key === sceneKey) ?? WELCOME_SCENES[0];

  const selectScene = (s: WelcomeScene) => {
    setSceneKey(s.key);
  };

  // Quick-action chips can reference bundled preset skills that the user never
  // installed. Best-effort install the shipped packages (idempotent folder
  // copy: byte-identical copies are skipped, drifted ones — stale versions from
  // an older install or user edits — are atomically replaced by the bundled
  // package) and let the skill registry reconcile pick them up, so the chip
  // works out of the box in the packaged app. Runs in the background — the
  // prompt prefill never waits.
  const ensurePresetSkills = async (ids: string[]) => {
    const root = await resolveActiveWorkspaceRoot().catch(() => "");
    if (!root) return;
    const results = await Promise.all(
      ids.map((id) => engineInstallSkillPackage(root, id, { overwrite: true }).catch(() => ({ ok: false }))),
    );
    const installedIds = ids.filter((_, index) => results[index]?.ok === true);
    if (installedIds.length > 0) {
      // 点击示例是一次显式启用：先落 registry 的 enabled:true，再让对账应用；
      // 否则 registry 里的历史 false 会把刚装好的技能挡在门外（与手机 ensure 同因）。
      await ensureSkillsEnabledInRegistry({ accountId, skillIds: installedIds }).catch(() => {});
      await notifySkillRegistryChanged({ accountId }).catch(() => {});
    }
  };

  // 内置附件（构建期内联的原始内容）：点击时转成 File，走与手动选择文件
  // 相同的上传链路。内容已内联，构造是同步且不会失败的。
  const buildActionFiles = (action: WelcomeAction): File[] => {
    const attachment = action.attachment;
    if (!attachment) return [];
    return [new File([attachment.content], attachment.name, { type: attachment.mimeType })];
  };

  const pickAction = async (action: WelcomeAction) => {
    const files = buildActionFiles(action);
    if (action.team) {
      // 先 await list 再清空+选中，避免 IPC 期间工具栏空闪；并同步 onSelectAgent。
      const team = (await listPresetTeams().catch(() => [])).find((t) => t.slug === action.team);
      const agentId = team?.primaryAgentId || action.teamPrimaryAgentId || action.team;
      const assetId = await resolveEnvAssetId(action.team).catch(() => null);
      clearActiveLeadAgent();
      consumePendingExpertPreset({ kind: "draft" });
      selectExpertPreset({
        kind: "team",
        id: action.team,
        name: team?.name || action.label,
        ...(team?.avatarSrc ? { avatarSrc: team.avatarSrc } : {}),
        prompt: action.prompt,
        ...(team?.summary ? { description: team.summary } : {}),
        agentId,
        teamSlug: action.team,
        packageSource: team?.source ?? "preset",
        ...(team?.version ? { version: team.version } : {}),
        ...(assetId ? { assetId } : {}),
        ...(team?.subagents?.length ? { memberIds: team.subagents.map((member) => member.id) } : {}),
      });
      onSelectAgent?.(agentId);
    } else if (action.expert) {
      // 与专家团相同：先 await list 再清空+选中，避免架构图绘制等单专家胶囊闪一下。
      const exp = (await listPresetExperts().catch(() => [])).find((e) => e.id === action.expert);
      const assetId = exp ? await resolveEnvAssetId(exp.id).catch(() => null) : null;
      clearActiveLeadAgent();
      consumePendingExpertPreset({ kind: "draft" });
      if (exp) {
        const agentId = exp.primaryAgentId || exp.id;
        selectExpertPreset({
          kind: "expert",
          id: exp.id,
          name: exp.name,
          avatarSrc: exp.avatarSrc,
          prompt: action.prompt,
          ...(exp.description ? { description: exp.description } : {}),
          agentId,
          expertSlug: exp.id,
          packageSource: exp.source ?? "preset",
          ...(exp.version ? { version: exp.version } : {}),
          ...(assetId ? { assetId } : {}),
        });
        onSelectAgent?.(agentId);
      }
    } else {
      clearActiveLeadAgent();
      consumePendingExpertPreset({ kind: "draft" });
    }
    if (action.skills?.length) void ensurePresetSkills(action.skills);
    setSelectedAction(action.label);
    onPickPrompt(action.prompt, action.skills, files);
  };

  return (
    <div data-lingxi-auth-anchor="" className={cn("flex w-full flex-col items-start", className)}>
      {/* 标题区 — 主标题 32/40 medium；深浅色同一字号。 */}
      <div className="flex items-center gap-5">
        <WelcomeHeroMark />
        <div className="flex min-w-0 flex-col gap-0.5 font-[var(--mw-font-family-cn)]">
          <h1 className="text-[32px] font-semibold leading-[40px] text-[color:var(--mw-welcome-title)]">
            {WELCOME_HERO_TITLE}
          </h1>
        </div>
      </div>

      {/* 分类 Tab — MasterGo 534:26649：深色轨 #3A3B3F、选中 #525256 白字。
          mt-4 放在 scenes 根上（margin 不进高亮 bbox），避免第五步高亮框顶上空一截。 */}
      <div data-home-guide="scenes" className="mt-4 flex w-full min-w-0 flex-col items-start">
      <div
        className="flex items-center gap-2 rounded-full p-2"
        style={{ backgroundColor: "var(--mw-welcome-scene-rail)" }}
      >
        {WELCOME_SCENES.map((s) => {
          const active = s.key === sceneKey;
          return (
            <button
              key={s.key}
              type="button"
              tabIndex={-1}
              onClick={() => selectScene(s)}
              className={cn(
                "flex h-[42px] items-center gap-2 rounded-full px-4 text-[16px] leading-6 transition-colors",
                active
                  ? "bg-[var(--mw-welcome-tab-active-bg)] font-medium text-[color:var(--mw-welcome-tab-active-fg)] shadow-[var(--mw-welcome-tab-shadow)]"
                  : "font-normal text-[color:var(--mw-welcome-tab-idle-fg)] hover:bg-[var(--mw-welcome-tab-active-bg)]/60",
              )}
            >
              <WelcomeIconGlyph icon={s.icon} size={18} />
              {s.label}
            </button>
          );
        })}
      </div>

      {/* 快捷胶囊保持单行；切换场景重新从左端展示。 */}
      {scene ? (
        <WelcomeActionsScroller key={scene.key} maxWidth={actionsMaxWidth}>
          {scene.actions.map((action) => (
            <HeroChip
              key={action.label}
              icon={action.icon}
              label={action.label}
              selected={action.label === selectedAction}
              onClick={() => void pickAction(action)}
              pending={(action.skills ?? []).some((skillId) => isPendingSkill({ name: skillId }, pendingSkillIds))}
              onApplyPending={() => applyPendingSkillsNow()}
            />
          ))}
        </WelcomeActionsScroller>
      ) : null}
      </div>

      {footer}
    </div>
  );
}
