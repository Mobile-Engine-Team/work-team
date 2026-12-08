import { useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  ClipboardList,
  Compass,
  FolderSearch,
  Lightbulb,
  ListTodo,
  MessageSquareText,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

type PromptTone = "ask" | "plan" | "collab" | "review";

type PromptChip = {
  id: string;
  label: string;
  prompt: string;
  tone: PromptTone;
  Icon: LucideIcon;
  /** Prefer when workspace already has tasks. */
  needsWork?: boolean;
  /** Prefer when workspace looks empty. */
  emptyOnly?: boolean;
};

const HABIT_KEY = "mw.home-prompt-habits";

const PROMPTS: PromptChip[] = [
  {
    id: "stuck",
    label: "未完成工作卡点",
    prompt: "目前哪些工作还没完成，分别卡在哪里？",
    tone: "ask",
    Icon: ListTodo,
    needsWork: true,
  },
  {
    id: "decisions",
    label: "近期决定变化",
    prompt: "最近的讨论改变了哪些决定？",
    tone: "review",
    Icon: MessageSquareText,
    needsWork: true,
  },
  {
    id: "compare",
    label: "对比项目进展",
    prompt: "对比各项目的进展和缺少的依据",
    tone: "plan",
    Icon: FolderSearch,
    needsWork: true,
  },
  {
    id: "inventory",
    label: "盘点现有资料",
    prompt: "这个工作区目前有哪些资料？还缺什么？",
    tone: "ask",
    Icon: Compass,
    emptyOnly: true,
  },
  {
    id: "week-risk",
    label: "本周发布风险",
    prompt: "帮我梳理本周发布风险，按严重程度排序并给出建议动作。",
    tone: "plan",
    Icon: Lightbulb,
  },
  {
    id: "standup",
    label: "生成站会摘要",
    prompt: "根据最近任务与讨论，生成一段简洁的站会进度摘要。",
    tone: "review",
    Icon: ClipboardList,
    needsWork: true,
  },
  {
    id: "split-tasks",
    label: "拆成可执行任务",
    prompt: "把下面这件事拆成可指派、可验收的任务清单，并标出依赖关系。",
    tone: "plan",
    Icon: ListTodo,
  },
  {
    id: "collab",
    label: "@ 伙伴一起推进",
    prompt: "@Work 一起梳理当前最值得推进的三件事，并建议分别找谁协作。",
    tone: "collab",
    Icon: AtSign,
  },
  {
    id: "decision-draft",
    label: "起草拍板口径",
    prompt: "把当前分歧整理成一段可直接发出的拍板口径，附上共识、取舍与下一步。",
    tone: "review",
    Icon: Sparkles,
  },
  {
    id: "owner-load",
    label: "看看谁最忙",
    prompt: "统计近期任务负责人的负载，标出过载风险与可顺延事项。",
    tone: "ask",
    Icon: FolderSearch,
    needsWork: true,
  },
  {
    id: "next-step",
    label: "下一步做什么",
    prompt: "基于当前工作区状态，给我今天最值得先做的三件事，并说明理由。",
    tone: "plan",
    Icon: Compass,
  },
  {
    id: "brief",
    label: "一句话项目简报",
    prompt: "用三句话简报当前协作空间：在做什么、卡在哪、需要谁拍板。",
    tone: "ask",
    Icon: MessageSquareText,
  },
];

type Habits = Record<string, number>;

function readHabits(): Habits {
  try {
    const raw = localStorage.getItem(HABIT_KEY);
    return raw ? (JSON.parse(raw) as Habits) : {};
  } catch {
    return {};
  }
}

function writeHabits(next: Habits) {
  try {
    localStorage.setItem(HABIT_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function pickPrompts(hasWork: boolean, habits: Habits): PromptChip[] {
  const pool = PROMPTS.filter((item) => {
    if (item.emptyOnly && hasWork) return false;
    if (item.needsWork && !hasWork) return false;
    return true;
  });
  return [...pool].sort((a, b) => {
    const score = (item: PromptChip) =>
      (habits[item.id] ?? 0) * 10 + (item.needsWork && hasWork ? 2 : 0) + (item.emptyOnly && !hasWork ? 2 : 0);
    return score(b) - score(a) || a.label.localeCompare(b.label, "zh");
  });
}

export function HomePromptMarquee({
  hasWork,
  onPick,
}: {
  hasWork: boolean;
  onPick: (prompt: string) => void;
}) {
  const [habits, setHabits] = useState<Habits>(() => readHabits());
  const [paused, setPaused] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const prompts = useMemo(() => pickPrompts(hasWork, habits), [hasWork, habits]);
  // Duplicate for seamless CSS marquee loop.
  const loop = useMemo(() => [...prompts, ...prompts], [prompts]);

  useEffect(() => {
    const node = trackRef.current;
    if (!node) return;
    const sync = () => setPaused(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    sync();
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  const choose = (item: PromptChip) => {
    const next = { ...habits, [item.id]: (habits[item.id] ?? 0) + 1 };
    setHabits(next);
    writeHabits(next);
    onPick(item.prompt);
  };

  if (!prompts.length) return null;

  return (
    <section className="wb-home-prompts" aria-label="常用提问提示">
      <header className="wb-home-prompts-head">
        <Sparkles size={13} aria-hidden />
        <span>试试这样问</span>
        <em>点击即可填入输入框</em>
      </header>
      <div
        className={"wb-home-prompts-viewport" + (paused ? " is-paused" : "")}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(window.matchMedia("(prefers-reduced-motion: reduce)").matches)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setPaused(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
          }
        }}
      >
        <div ref={trackRef} className="wb-home-prompts-track" role="list">
          {loop.map((item, index) => (
            <button
              key={`${item.id}-${index}`}
              type="button"
              role="listitem"
              className={"wb-home-prompt wb-home-prompt-" + item.tone}
              tabIndex={index >= prompts.length ? -1 : 0}
              aria-hidden={index >= prompts.length ? true : undefined}
              onClick={() => choose(item)}
            >
              <span className="wb-home-prompt-icon" aria-hidden>
                <item.Icon size={14} />
              </span>
              <span className="wb-home-prompt-copy">
                <strong>{item.label}</strong>
                <small>{item.prompt}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
