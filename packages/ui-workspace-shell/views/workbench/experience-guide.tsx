import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Bot,
  Check,
  ChevronLeft,
  Compass,
  FolderKanban,
  LayoutGrid,
  ListTodo,
  MessageSquareText,
  Radar,
  Sparkles,
  X,
} from "lucide-react";

export type GuideAction =
  | "focus-composer"
  | "suggest"
  | "show-partners"
  | "open-task"
  | "go-home"
  | "expand-sidebar"
  | "open-agents"
  | "open-squads"
  | "open-auto-tasks"
  | "open-auto-task-new"
  | "open-tasks"
  | "open-projects"
  | "open-projects-create"
  | "open-settings"
  | "open-task-display"
  | "open-recent-session"
  | "open-first-task"
  | "open-companion"
  | "open-suggestion";

type GuideStep = {
  title: string;
  body: string;
  tip?: string;
  target?: string;
  /** Run once when the step becomes active (e.g. navigate to a page). */
  enterAction?: GuideAction;
  action?: GuideAction;
  actionLabel?: string;
};

type GuideAccent = "ask" | "collab" | "space" | "agent" | "task" | "auto";

type GuideTheme = {
  id: string;
  title: string;
  subtitle: string;
  duration: string;
  accent: GuideAccent;
  icon: ReactNode;
  /** Feature flag / page assembly entry required to show this theme. */
  requires?: string;
  steps: GuideStep[];
};

type Hole = { top: number; left: number; width: number; height: number; radius: number };
type PanelPos = { top: number; left: number; placement: "above" | "below" | "left" | "right" | "center" };

const STORAGE_KEY = "mw.experience-guide.progress.v2";
const VIEW_PAD = 16;
const PANEL_GAP = 14;
const PANEL_WIDTH = 360;
const PICKER_WIDTH = 760;

const THEMES: GuideTheme[] = [
  {
    id: "first-session",
    title: "创建第一次会话",
    subtitle: "学会用首页输入框创建不同类型会话。",
    duration: "约 2 分钟 · 6 步",
    accent: "ask",
    icon: <MessageSquareText size={18} />,
    steps: [
      {
        title: "找到对话入口",
        body: "首页中央的输入区就是创建会话的起点。直接写内容即可，不必先找「新建会话」。",
        tip: "侧栏「新建」随时能回到这里；草稿会自动保留。",
        target: "composer",
        enterAction: "go-home",
        action: "focus-composer",
        actionLabel: "聚焦输入框",
      },
      {
        title: "先选「会话」还是「任务」",
        body: "输入框上方可切换类型。想先聊清楚、拉人协作，留在「会话」；已有明确事项要跟踪时，再学「创建任务」章节。",
        tip: "本主题只学创建会话。两种入口互不冲突，可随时切换。",
        target: "tabs",
      },
      {
        title: "与 Work 开聊：个人会话",
        body: "不 @ 任何人、直接提问并发送，会创建你与 Work 的个人会话。适合调研、起草、梳理思路。",
        tip: "没有思路时可点「填入建议」，先体验一次示例提问。",
        target: "suggest-fill",
        action: "suggest",
        actionLabel: "填入示例问题",
      },
      {
        title: "@ 伙伴：协作会话",
        body: "点 @ 选择成员、智能体或小队后再发送，会打开协作会话。选 1 位成员时偏私聊；多人则为群聊。",
        tip: "伙伴列表可筛选「全部 / 成员 / 智能体」。发送前只是草稿，发出后才真正建会话。",
        target: "mention",
        action: "show-partners",
        actionLabel: "打开伙伴列表",
      },
      {
        title: "选好项目与权限",
        body: "输入区下方可指定所属项目与执行权限。选对项目后，Work 会带着对应上下文回答。",
        tip: "不确定项目时先保持当前空间；权限只影响这次请求，不会改团队授权。",
        target: "scope-project",
      },
      {
        title: "发送即创建",
        body: "按 Enter 或点发送：无 @ 则进个人 Work 会话；有 @ 则按参与对象创建私聊或群聊。会话会出现在左侧「最近会话」。",
        tip: "Shift + Enter 换行，不会发送。",
        target: "send",
      },
    ],
  },
  {
    id: "session-skills",
    title: "会话里能做什么",
    subtitle: "统一聊天入口：管任务、查会话、推项目、检索与看板。",
    duration: "约 3 分钟 · 8 步",
    accent: "collab",
    icon: <Sparkles size={18} />,
    steps: [
      {
        title: "一个入口，多项能力",
        body: "与 Work 的对话是统一入口：可管理任务与评论、查询会话与成员、创建或调整项目与蓝图、做关键词检索，也能让它搭可视化看板、指引软件操作。权限跟随你当前身份。",
        tip: "不必切换多个后台页；用自然语言说清目标即可，Work 会按权限代查代改。",
        target: "composer",
        enterAction: "go-home",
        action: "focus-composer",
        actionLabel: "聚焦输入框",
      },
      {
        title: "任务：增删改查与评论",
        body: "可以直接说「建一条任务」「把状态改成进行中」「查我负责的阻塞项」「在这条任务下补一条评论」。新增、修改、删除、查询与评论（含删评论）都可走会话，范围受你的宿主权限约束。",
        tip: "需要长期跟踪时，也可切到「任务」页签或看板手动建——两边结果一致。",
        target: "tabs",
        action: "open-task",
        actionLabel: "打开新建任务",
      },
      {
        title: "会话：查列表、上下文与成员",
        body: "可让 Work 列出相关会话、回顾某次讨论的上下文、查看会话成员与基础信息。适合「上次和谁聊过发布风险」「这个群里有哪些智能体」一类问题。",
        tip: "左侧「最近会话」也可手动打开；会话查询走同一套权限，看不到无权内容。",
        target: "nav-recents",
        enterAction: "expand-sidebar",
      },
      {
        title: "项目与蓝图",
        body: "会话里可创建、修改、删除或查询项目，也可查询与调整蓝图。适合边讨论边落目标：「先建项目再挂任务」「按蓝图看还差哪一阶段」。",
        tip: "复杂编排仍可去「全部项目」页细调；会话适合快速落地与核对。",
        target: "nav-projects",
        action: "open-projects",
        actionLabel: "打开全部项目",
      },
      {
        title: "统一检索",
        body: "用关键词检索工作台内容（任务、会话、项目等），效果接近顶部全局搜索。适合「找出所有提到兼容性的讨论和任务」这类跨对象查找。",
        tip: "检索结果同样受权限过滤；找不到时先确认是否在当前空间、是否有权查看。",
        target: "composer",
        enterAction: "go-home",
        action: "focus-composer",
        actionLabel: "回到输入框",
      },
      {
        title: "可视化看板与操作指引",
        body: "需要进度一览时，可让 Work 新建或修改可视化看板（表格、图表等可交互视图）。不确定入口时，也可问「怎么邀请成员」「如何建任务」，它会给出步骤与可点入口，而不会替你提交表单。",
        tip: "生成的视图可固定到侧栏看板区，方便反复打开。",
        target: "nav-boards",
        enterAction: "expand-sidebar",
      },
      {
        title: "@ 伙伴一起做",
        body: "在会话中 @ 成员、智能体或小队，把人与能力拉进同一条讨论。可一次 @ 多个对象；关闭主动模式时，智能体通常需被 @ 或被回复才会介入。",
        tip: "主动模式与「多想一步」见第 6 章；伴随助手见第 5 章。",
        target: "mention",
        enterAction: "go-home",
        action: "show-partners",
        actionLabel: "打开伙伴列表",
      },
      {
        title: "Work 带着什么上下文",
        body: "每次回复会带上：团队角色设定、可用工具与技能的简要提示；私聊保留较完整近期上下文与会话 id；群聊带最近消息与会话 id；在任务里触发时带本次消息与任务 id。因此你可以说「就刚才那条」「按当前任务继续」。",
        tip: "换到新会话或新任务后，记得点明对象，避免沿用错上下文。",
        target: "composer",
        enterAction: "go-home",
      },
    ],
  },
  {
    id: "tasks-stack",
    title: "创建任务并盖楼推进",
    subtitle: "把事项建成任务，在动态区用评论盖楼协作。",
    duration: "约 2 分钟 · 5 步",
    accent: "task",
    icon: <LayoutGrid size={18} />,
    requires: "tasks",
    steps: [
      {
        title: "两种创建入口",
        body: "首页切到「任务」页签可一句话建任务；侧栏「全部任务」适合在看板里新建并指定分组。",
        tip: "也可以让智能体根据需求起草后再创建。",
        target: "tabs",
        enterAction: "go-home",
        action: "open-task",
        actionLabel: "打开新建任务",
      },
      {
        title: "打开全部任务",
        body: "侧栏「看板视图 → 全部任务」是任务主入口。创建后的事项都会出现在这里，便于指派与跟进。",
        tip: "点「显示」可切换看板、列表、表格等布局。",
        target: "nav-tasks",
        enterAction: "expand-sidebar",
        action: "open-tasks",
        actionLabel: "打开全部任务",
      },
      {
        title: "新建一条任务",
        body: "点「新建任务」，写清标题与关键信息。也可以在某一列的 + 上直接新建，任务会落入对应分组。",
        tip: "标题写清「谁要交付什么结果」，后续盖楼会更省事。",
        target: "tasks-create",
        enterAction: "open-tasks",
      },
      {
        title: "在动态区盖楼",
        body: "打开任一任务后，中间「动态」就是盖楼区：评论、回复、@ 智能体或成员，把讨论叠在任务上下文里，而不是另开聊天。",
        tip: "需要智能体执行时，在评论里 @ 它并写清诉求；也可回复它的消息继续推进。若还没有任务，可先新建一条再回来学。",
        target: "task-timeline",
        enterAction: "open-first-task",
        action: "open-first-task",
        actionLabel: "打开一条任务",
      },
      {
        title: "改状态，把盖楼收成结果",
        body: "讨论有结论后，在右侧属性区更新状态、负责人与截止日期。盖楼保留过程，属性沉淀结果，方便项目与看板统一查看。",
        tip: "下一章会学如何把任务挂进项目，用项目视角推进。",
        target: "task-timeline",
        enterAction: "open-first-task",
      },
    ],
  },
  {
    id: "projects-drive",
    title: "用项目管理和推进",
    subtitle: "创建项目，把任务与会话收拢到同一目标下。",
    duration: "约 2 分钟 · 5 步",
    accent: "space",
    icon: <FolderKanban size={18} />,
    steps: [
      {
        title: "打开全部项目",
        body: "侧栏「看板视图 → 全部项目」集中查看目标、蓝图与任务进度。事项变多时，先找项目再下钻更清晰。",
        tip: "「与我有关」也会按项目折叠你相关的会话与事项。",
        target: "nav-projects",
        enterAction: "expand-sidebar",
        action: "open-projects",
        actionLabel: "打开全部项目",
      },
      {
        title: "新建项目",
        body: "点「新建项目」，写下标题与描述。先明确目标与交付标准，再安排后续任务会更顺。",
        tip: "创建后可继续编辑蓝图、负责人与状态。",
        target: "projects-create",
        enterAction: "open-projects",
        action: "open-projects-create",
        actionLabel: "打开新建项目",
      },
      {
        title: "用蓝图安排任务",
        body: "进入项目后，可用蓝图规划阶段与任务关系，再落到具体任务。项目负责「为什么做 / 做到哪」，任务负责「谁在做」。",
        tip: "没有蓝图也可以先建任务，再逐步补计划。",
        target: "nav-projects",
        enterAction: "open-projects",
      },
      {
        title: "会话与提问挂到项目",
        body: "在首页提问或创建会话时，用下方项目选择器关联到对应项目。之后 Work 与协作上下文会跟着项目走。",
        tip: "群聊创建时也可选择所属项目。",
        target: "scope-project",
        enterAction: "go-home",
      },
      {
        title: "从项目推进日常",
        body: "日常路径建议：项目看目标与阻塞 → 任务盖楼推进 → 需要时再开会话深聊。项目是导航，不是替代盖楼。",
        tip: "侧栏看板区也能快速回到「全部任务 / 全部项目」。",
        target: "nav-boards",
        enterAction: "expand-sidebar",
      },
    ],
  },
  {
    id: "companion",
    title: "伴随助手怎么用",
    subtitle: "在会话或任务旁开侧栏，边问边填回正文。",
    duration: "约 2 分钟 · 4 步",
    accent: "agent",
    icon: <Bot size={18} />,
    steps: [
      {
        title: "它适合干什么",
        body: "伴随助手贴在当前会话或任务旁边，帮你梳理分歧、起草结论、总结盖楼，并可把结果填回评论区或正文。",
        tip: "它是「旁边参谋」，不会替代主会话里的多人协作。",
        target: "nav-recents",
        enterAction: "expand-sidebar",
      },
      {
        title: "会话里打开",
        body: "进入任一会话后，点右上角伴随助手图标，侧栏即开。可先打开最近会话再点入口。",
        tip: "个人 Work 会话与群聊/私聊都支持。",
        target: "room-companion",
        enterAction: "open-recent-session",
        action: "open-companion",
        actionLabel: "打开伴随助手",
      },
      {
        title: "任务里打开",
        body: "在任务详情右侧也可打开伴随助手，围绕当前任务提问，并把整理结果填回动态盖楼。",
        tip: "先打开一条任务，再点右侧「伴随助手」。若列表为空，可先建任务再试。",
        target: "task-companion",
        enterAction: "open-first-task",
        action: "open-companion",
        actionLabel: "打开伴随助手",
      },
      {
        title: "问完再填回",
        body: "在侧栏把结论问清楚后，用填回能力写进评论或正文，让主会话/任务里的人都看得到，而不是只留在侧栏。",
        tip: "侧栏上下文随关闭清空；重要结论记得落到盖楼或任务描述。",
        target: "task-companion",
        action: "open-companion",
        actionLabel: "再次打开",
      },
    ],
  },
  {
    id: "proactive",
    title: "主动模式与多想一步",
    subtitle: "学会主动回复、后台巡检，以及右下角提醒。",
    duration: "约 2 分钟 · 5 步",
    accent: "auto",
    icon: <Radar size={18} />,
    steps: [
      {
        title: "主动模式在哪",
        body: "群聊标题旁、任务详情工具栏可见「主动模式」开关。控制智能体要不要在没被 @ 时自行判断是否回复。",
        tip: "私聊没有该开关；默认偏安静，需要时再打开。",
        target: "active-mode",
        enterAction: "open-recent-session",
      },
      {
        title: "开与关的差别",
        body: "开启后：智能体按消息内容自行判断是否回复，无需每次 @。关闭后：仅被 @，或回复该智能体消息时才会触发。",
        tip: "热闹讨论、希望智能体盯着接话时打开；需要安静、少打扰时关闭。",
        target: "active-mode",
      },
      {
        title: "后台巡检在做什么",
        body: "Work 会在你浏览工作台时周期性巡检：看未归档任务、你负责的事项、会话关注点等，找出阻塞、逾期、缺负责人等信号。",
        tip: "你在连续输入、弹窗打开或页面隐藏时，巡检会暂缓，避免打断。",
        target: "work-suggestion",
        enterAction: "go-home",
      },
      {
        title: "右下角「多想一步」",
        body: "巡检发现值得关注的事时，右下角会出现提醒。点开就是「Work · 多想一步」：说明原因，并可「一起看一下」。",
        tip: "没有事项时展开也只是空态提示，不会乱编造。",
        target: "work-suggestion",
        action: "open-suggestion",
        actionLabel: "展开提醒",
      },
      {
        title: "跟进或稍后再说",
        body: "点「一起看一下」会开启一次针对该信号的查询会话；「一小时后再说」则暂时静音。同一信号不会整天反复打扰。",
        tip: "主动模式管「会话里谁先开口」；巡检与多想一步管「工作台外有没有该盯的事」。",
        target: "work-suggestion",
        action: "open-suggestion",
        actionLabel: "展开提醒",
      },
    ],
  },
];

type Progress = Record<string, number>;

function readProgress(): Progress {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Progress) : {};
  } catch {
    return {};
  }
}

function writeProgress(next: Progress) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota / private mode */
  }
}

function themeDone(progress: Progress, theme: GuideTheme) {
  return (progress[theme.id] ?? 0) >= theme.steps.length;
}

function themeAvailable(theme: GuideTheme, available?: ReadonlySet<string> | null) {
  if (!theme.requires) return true;
  if (!available) return true;
  return available.has(theme.requires);
}

function padForTarget(target?: string) {
  if (!target) return 10;
  if (target === "send" || target === "mention" || target === "suggest-fill" || target === "work-suggestion") return 8;
  if (target.startsWith("nav-") && target !== "nav-space-links" && target !== "nav-boards" && target !== "nav-recents")
    return 6;
  if (target === "tabs" || target === "scope" || target === "scope-project" || target === "scope-permission") return 6;
  if (
    target === "tasks-display" ||
    target === "agents-create" ||
    target === "auto-tasks-create" ||
    target === "tasks-create" ||
    target === "projects-create" ||
    target === "room-companion" ||
    target === "task-companion" ||
    target === "active-mode"
  )
    return 6;
  return 10;
}

function radiusForTarget(target?: string, size?: { width: number; height: number }) {
  if (target === "send" || target === "mention" || target === "work-suggestion") return 999;
  if (target === "nav-new") return 14;
  if (
    target === "tabs" ||
    target === "scope" ||
    target === "scope-project" ||
    target === "scope-permission" ||
    target === "suggest-fill" ||
    target === "tasks-display" ||
    target === "room-companion" ||
    target === "active-mode"
  )
    return 12;
  if (target?.startsWith("nav-") && target !== "nav-space-links" && target !== "nav-boards" && target !== "nav-recents")
    return 10;
  const shortest = Math.min(size?.width ?? 40, size?.height ?? 40);
  return Math.min(22, Math.max(12, shortest * 0.1));
}

function measureHole(target?: string): Hole | null {
  if (!target) return null;
  const el = document.querySelector<HTMLElement>(`[data-guide-target="${target}"]`);
  if (!el) {
    // Fallback: suggest-fill disappears after draft is filled.
    if (target === "suggest-fill") return measureHole("composer");
    if (target === "scope-project" || target === "scope-permission") return measureHole("scope");
    if (target === "partner-list") return measureHole("mention");
    if (target === "auto-tasks-create") return measureHole("auto-tasks-header");
    if (target === "agents-create") return measureHole("agents-header");
    if (target === "tasks-create") return measureHole("tasks-display");
    if (target === "projects-create") return measureHole("nav-projects");
    if (target === "room-companion" || target === "active-mode") return measureHole("nav-recents");
    if (target === "task-companion" || target === "task-timeline") return measureHole("nav-tasks");
    if (target === "work-suggestion") return null;
    return null;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  const pad = padForTarget(target);
  const top = Math.max(VIEW_PAD, rect.top - pad);
  const left = Math.max(VIEW_PAD, rect.left - pad);
  const right = Math.min(window.innerWidth - VIEW_PAD, rect.right + pad);
  const bottom = Math.min(window.innerHeight - VIEW_PAD, rect.bottom + pad);
  const width = Math.max(24, right - left);
  const height = Math.max(24, bottom - top);
  return {
    top,
    left,
    width,
    height,
    radius: radiusForTarget(target, { width, height }),
  };
}

function placePanel(hole: Hole | null, panel: { width: number; height: number }): PanelPos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(panel.width, vw - VIEW_PAD * 2);
  const height = Math.min(panel.height || 280, vh - VIEW_PAD * 2);

  if (!hole) {
    return {
      top: Math.max(VIEW_PAD, (vh - height) / 2),
      left: Math.max(VIEW_PAD, (vw - width) / 2),
      placement: "center",
    };
  }

  const candidates: Array<{ placement: PanelPos["placement"]; top: number; left: number; score: number }> = [];
  const clampLeft = (left: number) => Math.min(Math.max(VIEW_PAD, left), vw - width - VIEW_PAD);
  const clampTop = (top: number) => Math.min(Math.max(VIEW_PAD, top), vh - height - VIEW_PAD);
  const alignX = clampLeft(hole.left + hole.width / 2 - width / 2);
  const alignY = clampTop(hole.top + hole.height / 2 - height / 2);

  const aboveTop = hole.top - PANEL_GAP - height;
  if (aboveTop >= VIEW_PAD) {
    candidates.push({ placement: "above", top: aboveTop, left: alignX, score: 400 + aboveTop });
  }
  const belowTop = hole.top + hole.height + PANEL_GAP;
  if (belowTop + height <= vh - VIEW_PAD) {
    candidates.push({ placement: "below", top: belowTop, left: alignX, score: 360 + (vh - belowTop - height) });
  }
  const rightLeft = hole.left + hole.width + PANEL_GAP;
  if (rightLeft + width <= vw - VIEW_PAD) {
    candidates.push({ placement: "right", top: alignY, left: rightLeft, score: 320 + (vw - rightLeft - width) });
  }
  const leftLeft = hole.left - PANEL_GAP - width;
  if (leftLeft >= VIEW_PAD) {
    candidates.push({ placement: "left", top: alignY, left: leftLeft, score: 300 + leftLeft });
  }

  if (!candidates.length) {
    const spaceAbove = hole.top - VIEW_PAD;
    const spaceBelow = vh - (hole.top + hole.height) - VIEW_PAD;
    if (spaceBelow >= spaceAbove) {
      return { placement: "below", top: clampTop(belowTop), left: alignX };
    }
    return { placement: "above", top: clampTop(Math.max(VIEW_PAD, hole.top - PANEL_GAP - height)), left: alignX };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return { placement: best.placement, top: best.top, left: best.left };
}

function arrowStyle(
  placement: PanelPos["placement"],
  hole: Hole | null,
  panel: PanelPos,
  size: { width: number; height: number },
): CSSProperties | null {
  if (!hole || placement === "center") return null;
  const holeCX = hole.left + hole.width / 2;
  const holeCY = hole.top + hole.height / 2;
  const inset = 18;

  if (placement === "above" || placement === "below") {
    const left = Math.min(Math.max(inset, holeCX - panel.left - 7), size.width - inset - 14);
    return placement === "above" ? { left, bottom: -6 } : { left, top: -6 };
  }

  const top = Math.min(Math.max(inset, holeCY - panel.top - 7), size.height - inset - 14);
  return placement === "left" ? { top, right: -6 } : { top, left: -6 };
}

export function ExperienceGuideTrigger({
  onOpen,
  hasProgress,
}: {
  onOpen: () => void;
  hasProgress?: boolean;
}) {
  return (
    <button type="button" className="wb-guide-entry" onClick={onOpen}>
      <Compass size={15} />
      体验引导
      {hasProgress ? <span className="wb-guide-entry-dot" aria-hidden /> : null}
      <ArrowRight size={13} />
    </button>
  );
}

export function ExperienceGuide({
  open,
  onClose,
  onAction,
  available,
}: {
  open: boolean;
  onClose: () => void;
  onAction?: (action: GuideAction) => void;
  available?: ReadonlySet<string> | null;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState<Progress>(() => readProgress());
  const [themeId, setThemeId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [hole, setHole] = useState<Hole | null>(null);
  const [panelPos, setPanelPos] = useState<PanelPos>(() => {
    if (typeof window === "undefined") return { top: 80, left: 80, placement: "center" };
    return placePanel(null, { width: PICKER_WIDTH, height: 380 });
  });
  const [placed, setPlaced] = useState(false);
  const scrolledTarget = useRef<string | null>(null);
  const enteredStep = useRef<string | null>(null);

  const themes = useMemo(
    () => THEMES.filter((theme) => themeAvailable(theme, available)),
    [available],
  );
  const theme = useMemo(
    () => themes.find((item) => item.id === themeId) ?? null,
    [themeId, themes],
  );
  const step = theme?.steps[stepIndex];
  const doneCount = themes.filter((item) => themeDone(progress, item)).length;

  useEffect(() => {
    if (!open) {
      setThemeId(null);
      setStepIndex(0);
      setHole(null);
      setPlaced(false);
      scrolledTarget.current = null;
      enteredStep.current = null;
      return;
    }
    setProgress(readProgress());
    const frame = requestAnimationFrame(() => {
      const focusable = panelRef.current?.querySelector<HTMLElement>(
        "button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])",
      );
      focusable?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open || !theme || !step) return;
    const key = `${theme.id}:${stepIndex}:${step.enterAction ?? ""}`;
    if (!step.enterAction || enteredStep.current === key) return;
    enteredStep.current = key;
    const timer = window.setTimeout(() => onAction?.(step.enterAction!), 40);
    return () => window.clearTimeout(timer);
  }, [open, theme, step, stepIndex, onAction]);

  useLayoutEffect(() => {
    if (!open) return;

    let raf = 0;
    let cancelled = false;
    const target = step?.target;
    const targetKey = `${themeId ?? ""}:${stepIndex}:${target ?? ""}`;
    setPlaced(false);
    if (!target) setHole(null);

    const sync = () => {
      if (cancelled) return;
      const targetEl = target
        ? document.querySelector<HTMLElement>(`[data-guide-target="${target}"]`)
        : null;

      if (targetEl && scrolledTarget.current !== targetKey) {
        const rect = targetEl.getBoundingClientRect();
        const fullyVisible =
          rect.top >= VIEW_PAD &&
          rect.bottom <= window.innerHeight - VIEW_PAD &&
          rect.left >= VIEW_PAD &&
          rect.right <= window.innerWidth - VIEW_PAD;
        if (!fullyVisible) {
          targetEl.scrollIntoView({ block: "center", inline: "nearest" });
        }
        scrolledTarget.current = targetKey;
      }

      const nextHole = measureHole(target);
      const size = {
        width: panelRef.current?.offsetWidth || (theme ? PANEL_WIDTH : PICKER_WIDTH),
        height: panelRef.current?.offsetHeight || 280,
      };
      setHole(nextHole);
      setPanelPos(placePanel(nextHole, size));
      setPlaced(true);
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    };

    schedule();
    const timers = [60, 180, 400, 800, 1400].map((ms) => window.setTimeout(schedule, ms));

    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    const observed = target
      ? document.querySelector<HTMLElement>(`[data-guide-target="${target}"]`)
      : null;
    if (observed && ro) ro.observe(observed);
    if (panelRef.current && ro) ro.observe(panelRef.current);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      timers.forEach((id) => window.clearTimeout(id));
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      ro?.disconnect();
    };
  }, [open, step?.target, themeId, stepIndex, theme]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (themeId) {
          setThemeId(null);
          setStepIndex(0);
        } else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, themeId, onClose]);

  if (!open || typeof document === "undefined") return null;

  const markStep = (id: string, index: number) => {
    setProgress((prev) => {
      const next = { ...prev, [id]: Math.max(prev[id] ?? 0, index + 1) };
      writeProgress(next);
      return next;
    });
  };

  const openTheme = (id: string) => {
    const selected = themes.find((item) => item.id === id);
    if (!selected) return;
    const saved = progress[id] ?? 0;
    enteredStep.current = null;
    setThemeId(id);
    setStepIndex(saved >= selected.steps.length ? 0 : saved);
  };

  const goNext = () => {
    if (!theme) return;
    markStep(theme.id, stepIndex);
    if (stepIndex >= theme.steps.length - 1) {
      setThemeId(null);
      setStepIndex(0);
      return;
    }
    setStepIndex((value) => value + 1);
  };

  const goPrev = () => {
    if (!theme) return;
    if (stepIndex === 0) {
      setThemeId(null);
      return;
    }
    setStepIndex((value) => value - 1);
  };

  const measuredPanel = {
    width: panelRef.current?.offsetWidth || (theme ? PANEL_WIDTH : PICKER_WIDTH),
    height: panelRef.current?.offsetHeight || 280,
  };
  const arrow = arrowStyle(panelPos.placement, hole, panelPos, measuredPanel);
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const node = (
    <div className="wb-guide-root" role="presentation">
      {hole ? (
        <>
          <button
            type="button"
            className="wb-guide-scrim-part"
            style={{ top: 0, left: 0, width: "100%", height: Math.max(0, hole.top) }}
            aria-label="关闭体验引导"
            onClick={onClose}
          />
          <button
            type="button"
            className="wb-guide-scrim-part"
            style={{
              top: hole.top,
              left: 0,
              width: Math.max(0, hole.left),
              height: hole.height,
            }}
            aria-label="关闭体验引导"
            onClick={onClose}
          />
          <button
            type="button"
            className="wb-guide-scrim-part"
            style={{
              top: hole.top,
              left: hole.left + hole.width,
              width: Math.max(0, vw - hole.left - hole.width),
              height: hole.height,
            }}
            aria-label="关闭体验引导"
            onClick={onClose}
          />
          <button
            type="button"
            className="wb-guide-scrim-part"
            style={{
              top: hole.top + hole.height,
              left: 0,
              width: "100%",
              height: Math.max(0, vh - hole.top - hole.height),
            }}
            aria-label="关闭体验引导"
            onClick={onClose}
          />
          <div
            className={"wb-guide-spotlight" + (placed ? " is-ready" : "")}
            style={{
              top: hole.top,
              left: hole.left,
              width: hole.width,
              height: hole.height,
              borderRadius: hole.radius,
            }}
            aria-hidden
          />
        </>
      ) : (
        <button type="button" className="wb-guide-scrim" aria-label="关闭体验引导" onClick={onClose} />
      )}

      <div
        ref={panelRef}
        className={
          "wb-guide-panel" +
          (theme ? " is-step" : " is-picker") +
          (panelPos.placement !== "center" ? ` is-${panelPos.placement}` : "") +
          (placed ? " is-ready" : "")
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          top: panelPos.top,
          left: panelPos.left,
          width: theme
            ? Math.min(PANEL_WIDTH, vw - VIEW_PAD * 2)
            : Math.min(PICKER_WIDTH, vw - VIEW_PAD * 2),
        }}
      >
        {arrow && <span className={"wb-guide-arrow is-" + panelPos.placement} style={arrow} aria-hidden />}
        {!theme ? (
          <>
            <header className="wb-guide-hero">
              <div className="wb-guide-hero-mark" aria-hidden>
                <Sparkles size={16} />
              </div>
              <div className="wb-guide-hero-copy">
                <p className="wb-guide-kicker">新手体验</p>
                <h2 id={titleId}>选一章，独立学会一项能力</h2>
                <p>
                  从第一次会话、会话协作、任务盖楼，到项目、伴随助手与主动提醒——可按顺序学，也可只学当前需要的。
                  <span className="wb-guide-progress-pill">
                    已完成 {doneCount}/{themes.length}
                  </span>
                </p>
              </div>
              <button type="button" className="wb-guide-close" aria-label="关闭" onClick={onClose}>
                <X size={16} />
              </button>
            </header>
            <div className="wb-guide-themes">
              {themes.map((item, index) => {
                const done = themeDone(progress, item);
                const seen = progress[item.id] ?? 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={"wb-guide-theme wb-guide-theme-" + item.accent}
                    onClick={() => openTheme(item.id)}
                  >
                    <span className="wb-guide-theme-index">{String(index + 1).padStart(2, "0")}</span>
                    <span className="wb-guide-theme-icon">{item.icon}</span>
                    <span className="wb-guide-theme-body">
                      <strong>{item.title}</strong>
                      <em>{item.subtitle}</em>
                      <small>
                        {item.duration}
                        {done ? " · 已完成" : seen > 0 ? ` · 学到第 ${seen} 步` : ""}
                      </small>
                    </span>
                    <span className="wb-guide-theme-go" aria-hidden>
                      {done ? <Check size={15} /> : <ArrowRight size={15} />}
                    </span>
                  </button>
                );
              })}
            </div>
            <footer className="wb-guide-foot">
              <ListTodo size={14} />
              <span>建议顺序：建会话 → 会话能力 → 任务盖楼 → 项目管理 → 伴随助手 → 主动模式与多想一步。</span>
            </footer>
          </>
        ) : (
          <>
            <header className="wb-guide-step-head">
              <button type="button" className="wb-guide-back" onClick={goPrev}>
                <ChevronLeft size={16} />
                {stepIndex === 0 ? "主题" : "上一步"}
              </button>
              <div className="wb-guide-step-meta">
                <p className="wb-guide-kicker">{theme.title}</p>
                <h2 id={titleId}>{step?.title}</h2>
              </div>
              <button type="button" className="wb-guide-close" aria-label="关闭" onClick={onClose}>
                <X size={16} />
              </button>
            </header>
            <div className="wb-guide-progress" aria-hidden>
              {theme.steps.map((_, index) => (
                <i key={index} data-on={index <= stepIndex ? "true" : undefined} />
              ))}
            </div>
            <div className="wb-guide-step-body">
              <p>{step?.body}</p>
              {step?.tip && <p className="wb-guide-tip">{step.tip}</p>}
            </div>
            <footer className="wb-guide-step-actions">
              <span>
                {stepIndex + 1} / {theme.steps.length}
              </span>
              <div>
                {step?.action && step.actionLabel && (
                  <button
                    type="button"
                    className="wb-guide-secondary"
                    onClick={() => onAction?.(step.action!)}
                  >
                    {step.actionLabel}
                  </button>
                )}
                <button type="button" className="wb-guide-primary" onClick={goNext}>
                  {stepIndex >= theme.steps.length - 1 ? "完成本主题" : "下一步"}
                  <ArrowRight size={15} />
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(node, document.body);
}

export function experienceGuideHasProgress() {
  const progress = readProgress();
  return THEMES.some((theme) => (progress[theme.id] ?? 0) > 0);
}
