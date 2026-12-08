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
  AtSign,
  Bot,
  Check,
  ChevronLeft,
  Compass,
  LayoutGrid,
  ListTodo,
  MessageSquareText,
  PanelLeft,
  Sparkles,
  Workflow,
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
  | "open-settings"
  | "open-task-display";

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

const STORAGE_KEY = "mw.experience-guide.progress";
const VIEW_PAD = 16;
const PANEL_GAP = 14;
const PANEL_WIDTH = 360;
const PICKER_WIDTH = 420;

const THEMES: GuideTheme[] = [
  {
    id: "ask-work",
    title: "向 Work 提问",
    subtitle: "从首页输入框开始，完成一次完整提问。",
    duration: "约 2 分钟 · 6 步",
    accent: "ask",
    icon: <MessageSquareText size={18} />,
    steps: [
      {
        title: "找到对话入口",
        body: "首页中央的输入区就是与 Work 对话的地方。直接写问题即可，不必先新建会话。",
        tip: "欢迎区下方的输入框始终可用；有未完成草稿时会自动保留。",
        target: "composer",
        enterAction: "go-home",
        action: "focus-composer",
        actionLabel: "聚焦输入框",
      },
      {
        title: "会话与任务切换",
        body: "输入框上方可在「会话」与「任务」之间切换。想先聊清楚用会话；需要跟踪进度时切到任务。",
        tip: "本主题先留在「会话」。创建可跟踪工作项时，可另学「用看板跟进任务」。",
        target: "tabs",
      },
      {
        title: "写下你的问题",
        body: "用一句话说清想做什么，例如总结文档、梳理风险，或让 Work 帮你起草方案。目标越具体，回答越可用。",
        tip: "没有思路时，可点「填入建议」先体验一次示例提问。",
        target: "suggest-fill",
        action: "suggest",
        actionLabel: "填入示例问题",
      },
      {
        title: "确认项目范围",
        body: "输入区下方可选择项目。选对项目后，Work 会在对应上下文中回答，并带上本机工作目录（如已配置）。",
        tip: "不确定时先保持「当前协作空间」，之后随时可改。",
        target: "scope-project",
      },
      {
        title: "选择执行权限",
        body: "「默认权限」适合大多数提问；需要更深入读写时，可切换为「完全访问」。这只影响本次 Work 请求，不会额外授权。",
        tip: "权限选项保存在这次提问里，不会改变团队或设备权限。",
        target: "scope-permission",
      },
      {
        title: "发送并查看回答",
        body: "按 Enter 或点发送开启对话。回答会出现在会话中，可继续追问；若生成了视图，还可固定到侧栏看板。",
        tip: "Shift + Enter 换行，不会发送。",
        target: "send",
      },
    ],
  },
  {
    id: "collaborate",
    title: "@ 伙伴一起协作",
    subtitle: "把智能体、小队或成员拉进对话，一起推进。",
    duration: "约 2 分钟 · 5 步",
    accent: "collab",
    icon: <AtSign size={18} />,
    steps: [
      {
        title: "打开伙伴选择",
        body: "在输入区点 @，或点首页「@ 伙伴，开始协作」，即可打开可协作对象列表。",
        tip: "伙伴包括成员、智能体与智能体小队。",
        target: "mention",
        enterAction: "go-home",
        action: "show-partners",
        actionLabel: "打开伙伴列表",
      },
      {
        title: "浏览可选伙伴",
        body: "列表可按「全部 / 成员 / 智能体」筛选，也支持搜索。选中后会以 @ 形式写入输入内容。",
        tip: "选择只写入草稿，发送后才真正开始协作。",
        target: "partner-list",
        enterAction: "show-partners",
        action: "show-partners",
        actionLabel: "再次打开列表",
      },
      {
        title: "选择协作对象",
        body: "挑选一位智能体、小队或成员。不确定时，可先选 Work 相关伙伴试一次，熟悉流程。",
        tip: "需要长期复用的能力，可先到「智能体」目录创建，再回来 @。",
        target: "partner-list",
        enterAction: "show-partners",
      },
      {
        title: "写清协作诉求",
        body: "在 @ 之后补上目标，例如「一起梳理本周发布风险」或「帮我拆成可执行任务」。诉求越清楚，对方越容易接上。",
        tip: "可以一次 @ 多个伙伴，让他们在同一条消息里协同。",
        target: "composer",
        action: "focus-composer",
        actionLabel: "回到输入框",
      },
      {
        title: "需要时直接建任务",
        body: "若这件事要跟踪进度、指派负责人，可切到「任务」页签创建任务，把讨论沉淀为可跟进的工作项。",
        tip: "会话适合想清楚；任务适合跟到底。两边可以互相补充。",
        target: "tabs",
        action: "open-task",
        actionLabel: "打开新建任务",
      },
    ],
  },
  {
    id: "find-space",
    title: "认识左侧工作台",
    subtitle: "搞清新建、能力入口、最近会话与看板分别做什么。",
    duration: "约 2 分钟 · 5 步",
    accent: "space",
    icon: <PanelLeft size={18} />,
    steps: [
      {
        title: "用「新建」回到起点",
        body: "侧栏顶部的「新建」会回到首页提问/建任务入口。迷路时点这里，最不容易走丢。",
        tip: "窄屏下侧栏可收起；需要时再展开，以免挡住主内容。",
        target: "nav-new",
        enterAction: "expand-sidebar",
        action: "go-home",
        actionLabel: "回到首页",
      },
      {
        title: "四个能力入口",
        body: "「协作空间」「智能体」「智能体小队」「自动任务」是空间里的主要能力入口，从这里进入对应目录与配置。",
        tip: "当前所在页会在侧栏高亮，方便确认位置。",
        target: "nav-space-links",
        enterAction: "expand-sidebar",
      },
      {
        title: "协作空间",
        body: "协作空间用于查看成员、邀请与空间设置。加人、调权限、了解谁在这个空间，都从这里开始。",
        tip: "只是先认识入口；具体邀请流程可在进入后再慢慢试。",
        target: "nav-settings",
        action: "open-settings",
        actionLabel: "打开协作空间",
      },
      {
        title: "最近会话",
        body: "你与 Work、伙伴或智能体的对话会出现在这里。未读会标数字；重要会话可置顶，方便每天回来接着做。",
        tip: "会话右侧 ··· 可置顶、重命名或归档。",
        target: "nav-recents",
      },
      {
        title: "看板与项目",
        body: "「全部任务」「全部项目」以及你固定的视图，都在看板区域。用来跟进度、找项目、回看固定结果。",
        tip: "在会话里固定视图后，也会出现在这个区域。",
        target: "nav-boards",
      },
    ],
  },
  {
    id: "use-agents",
    title: "找到并使用智能体",
    subtitle: "从目录发现智能体，再在对话里 @ 召唤。",
    duration: "约 2 分钟 · 4 步",
    accent: "agent",
    icon: <Bot size={18} />,
    requires: "agents",
    steps: [
      {
        title: "打开智能体目录",
        body: "侧栏点「智能体」，进入智能体目录。这里集中管理可复用的能力与助手。",
        tip: "若侧栏已收起，先展开再找入口。",
        target: "nav-agents",
        enterAction: "expand-sidebar",
        action: "open-agents",
        actionLabel: "打开智能体",
      },
      {
        title: "浏览范围与列表",
        body: "顶部可切换查看范围（如全部 / 我创建的）。用搜索与筛选快速定位已有智能体。",
        tip: "先逛一圈现有智能体，避免重复创建。",
        target: "agents-scopes",
        enterAction: "open-agents",
      },
      {
        title: "创建或打开智能体",
        body: "需要新能力时点「创建智能体」；已有合适的，直接点开详情，可发起对话或分配工作。",
        tip: "创建后记得回来在对话里 @ 它，才会进入具体协作。",
        target: "agents-create",
        enterAction: "open-agents",
      },
      {
        title: "在对话里 @ 召唤",
        body: "回到首页输入区，用 @ 把智能体拉进对话。目录负责沉淀能力，对话负责当场协作。",
        tip: "也可在「智能体小队」里把多个智能体编成一组，一次 @ 整队。",
        target: "mention",
        enterAction: "go-home",
        action: "show-partners",
        actionLabel: "打开伙伴列表",
      },
    ],
  },
  {
    id: "track-work",
    title: "用看板跟进任务",
    subtitle: "从全部任务进入，学会新建与切换视图。",
    duration: "约 2 分钟 · 4 步",
    accent: "task",
    icon: <LayoutGrid size={18} />,
    requires: "tasks",
    steps: [
      {
        title: "打开全部任务",
        body: "侧栏「看板视图」里的「全部任务」是任务主入口。所有可跟踪工作项都可以从这里找到。",
        tip: "若只想从一句话创建任务，也可在首页切到「任务」页签。",
        target: "nav-tasks",
        enterAction: "expand-sidebar",
        action: "open-tasks",
        actionLabel: "打开全部任务",
      },
      {
        title: "新建任务",
        body: "点右上角「新建任务」，填写标题与关键信息。创建后会出现在当前看板/列表中，便于指派与跟进。",
        tip: "也可以在某一列的 + 上直接新建，任务会落入对应分组。",
        target: "tasks-create",
        enterAction: "open-tasks",
      },
      {
        title: "切换视图布局",
        body: "点「显示」可在看板、列表、表格、泳道等布局间切换，并调整分组与排序，让进度一眼可读。",
        tip: "先点「显示」打开面板，再挑选布局；不同布局适合不同跟进习惯。",
        target: "tasks-display",
        enterAction: "open-tasks",
        action: "open-task-display",
        actionLabel: "打开显示选项",
      },
      {
        title: "全部项目",
        body: "「全部项目」按项目收纳工作。任务多了以后，先定位项目，再下钻任务，会更清晰。",
        tip: "侧栏「与我有关」也会按项目折叠你相关的会话与事项。",
        target: "nav-projects",
        action: "open-projects",
        actionLabel: "打开全部项目",
      },
    ],
  },
  {
    id: "automate",
    title: "让自动任务替你盯着",
    subtitle: "用触发与编排，把重复劳动交给自动任务。",
    duration: "约 2 分钟 · 3 步",
    accent: "auto",
    icon: <Workflow size={18} />,
    requires: "auto-tasks",
    steps: [
      {
        title: "打开自动任务",
        body: "侧栏进入「自动任务」。这里配置监听群聊、任务变更与定时等事件，并自动通知或请求智能体执行。",
        tip: "适合「每次发生某事就做某事」的重复流程。",
        target: "nav-auto-tasks",
        enterAction: "expand-sidebar",
        action: "open-auto-tasks",
        actionLabel: "打开自动任务",
      },
      {
        title: "先看它能做什么",
        body: "页头说明了自动任务的定位：监听事件 → 通知或呼叫智能体。先建立心智模型，再去画布上编排。",
        tip: "没有权限新建时，仍可浏览已有自动任务，了解团队在用的流程。",
        target: "auto-tasks-header",
        enterAction: "open-auto-tasks",
      },
      {
        title: "新建并进入画布",
        body: "点「新建自动任务」进入编排画布。从触发源开始，拖拽节点、连线，把条件与动作串起来。",
        tip: "可从「新人入群」「群新消息」等常见触发源起步，再逐步加条件与动作。",
        target: "auto-tasks-create",
        enterAction: "open-auto-tasks",
        action: "open-auto-task-new",
        actionLabel: "新建自动任务",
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
  if (target === "send" || target === "mention" || target === "suggest-fill") return 8;
  if (target.startsWith("nav-") && target !== "nav-space-links" && target !== "nav-boards" && target !== "nav-recents")
    return 6;
  if (target === "tabs" || target === "scope" || target === "scope-project" || target === "scope-permission") return 6;
  if (target === "tasks-display" || target === "agents-create" || target === "auto-tasks-create" || target === "tasks-create")
    return 6;
  return 10;
}

function radiusForTarget(target?: string, size?: { width: number; height: number }) {
  if (target === "send" || target === "mention") return 999;
  if (target === "nav-new") return 14;
  if (
    target === "tabs" ||
    target === "scope" ||
    target === "scope-project" ||
    target === "scope-permission" ||
    target === "suggest-fill" ||
    target === "tasks-display"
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
    return placePanel(null, { width: PICKER_WIDTH, height: 420 });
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
                <h2 id={titleId}>选一个主题，跟着做一遍</h2>
                <p>
                  从提问、协作到侧栏、智能体、看板与自动任务，可按顺序学，也可只学当前需要的。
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
              <span>建议顺序：提问 → 协作 → 认识侧栏 → 智能体 → 看板 → 自动任务。</span>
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
