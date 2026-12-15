import { useMemo } from "react";
import {
  AtSign,
  ClipboardList,
  ListTodo,
  MessageSquareText,
  RefreshCw,
  Sparkles,
  Target,
  Users,
  type LucideIcon,
} from "lucide-react";

export type ComposerPrompt = {
  id: string;
  label: string;
  prompt: string;
  Icon?: LucideIcon;
};

export type PromptPhase = "start" | "draft" | "followup";

const AGENT_START: ComposerPrompt[] = [
  {
    id: "capabilities",
    label: "你能帮我做什么",
    prompt: "先介绍一下你擅长什么，以及我可以怎么和你协作。",
    Icon: Sparkles,
  },
  {
    id: "summarize",
    label: "帮我梳理现状",
    prompt: "根据你掌握的上下文，帮我梳理当前最值得关注的三件事。",
    Icon: ClipboardList,
  },
  {
    id: "split",
    label: "拆成可执行任务",
    prompt: "把下面这件事拆成可指派、可验收的小任务，并标出依赖。",
    Icon: ListTodo,
  },
  {
    id: "draft",
    label: "起草一段口径",
    prompt: "帮我起草一段可直接发出的回复或拍板口径，语气专业简洁。",
    Icon: MessageSquareText,
  },
];

const ROOM_START: ComposerPrompt[] = [
  {
    id: "hello",
    label: "打个招呼开场",
    prompt: "大家好，我们先同步一下当前进展和待确认事项。",
    Icon: Users,
  },
  {
    id: "mention-work",
    label: "@Work 帮忙梳理",
    prompt: "@Work 根据刚才讨论，帮我整理共识、分歧和下一步建议。",
    Icon: AtSign,
  },
  {
    id: "split-room",
    label: "拆成可执行任务",
    prompt: "请帮我把这件事拆成可指派的任务清单，并标出负责人和依赖。",
    Icon: ListTodo,
  },
  {
    id: "decision",
    label: "起草拍板口径",
    prompt: "把当前分歧整理成一段可直接发出的拍板口径，附上取舍与下一步。",
    Icon: MessageSquareText,
  },
];

function draftBatch(variant: "agent" | "room", draft: string): ComposerPrompt[] {
  const body = draft.trim();
  const agent = variant === "agent";
  return [
    {
      id: "draft-polish",
      label: "写得更具体",
      prompt: `请把下面内容改得更具体、可执行：\n\n${body}`,
      Icon: Target,
    },
    {
      id: "draft-criteria",
      label: "补充验收标准",
      prompt: `${body}\n\n请再帮我补上清晰的验收标准。`,
      Icon: ClipboardList,
    },
    {
      id: "draft-tasks",
      label: "改成任务清单",
      prompt: `请把下面内容拆成可指派的任务清单：\n\n${body}`,
      Icon: ListTodo,
    },
    {
      id: "draft-next",
      label: agent ? "补上下一步" : "@Work 帮忙完善",
      prompt: agent
        ? `${body}\n\n请基于以上内容，补上建议的下一步动作。`
        : `@Work 请完善下面这段话，让它更适合在群里讨论：\n\n${body}`,
      Icon: agent ? RefreshCw : AtSign,
    },
  ];
}

function followupBatch(variant: "agent" | "room"): ComposerPrompt[] {
  if (variant === "room") {
    return [
      {
        id: "fu-summary",
        label: "@Work 总结刚才",
        prompt: "@Work 请总结刚才讨论的共识、分歧和建议下一步。",
        Icon: AtSign,
      },
      {
        id: "fu-tasks",
        label: "整理成任务",
        prompt: "请把刚才讨论整理成可指派的任务，并建议负责人。",
        Icon: ListTodo,
      },
      {
        id: "fu-decision",
        label: "起草拍板口径",
        prompt: "根据刚才讨论，起草一段可直接发出的拍板口径。",
        Icon: MessageSquareText,
      },
      {
        id: "fu-ask",
        label: "追问关键细节",
        prompt: "关于刚才提到的关键点，再展开说明一下依据和风险。",
        Icon: Sparkles,
      },
    ];
  }
  return [
    {
      id: "fu-continue",
      label: "继续往下拆",
      prompt: "请基于刚才的回答，继续往下拆成可执行步骤。",
      Icon: ListTodo,
    },
    {
      id: "fu-risk",
      label: "标出风险点",
      prompt: "请指出刚才方案里主要的风险、假设和需要确认的事项。",
      Icon: Target,
    },
    {
      id: "fu-summary",
      label: "用三句话总结",
      prompt: "请用三句话总结刚才的结论，方便我转发。",
      Icon: ClipboardList,
    },
    {
      id: "fu-decision",
      label: "改成拍板口径",
      prompt: "请把刚才内容改成一段可直接发出的拍板口径。",
      Icon: MessageSquareText,
    },
  ];
}

const FALLBACK_ICONS: LucideIcon[] = [Sparkles, ClipboardList, ListTodo, MessageSquareText];

export function resolvePromptPhase(hasMessages: boolean, hasDraft: boolean): PromptPhase {
  if (hasDraft) return "draft";
  if (hasMessages) return "followup";
  return "start";
}

export function ComposerPromptCards({
  prompts,
  disabled,
  onPick,
  variant = "agent",
  phase = "start",
  draft = "",
}: {
  prompts?: ComposerPrompt[] | null;
  disabled?: boolean;
  onPick: (prompt: string) => void;
  variant?: "agent" | "room";
  phase?: PromptPhase;
  draft?: string;
}) {
  const items = useMemo(() => {
    if (phase === "draft" && draft.trim()) return draftBatch(variant, draft);
    if (phase === "followup") return followupBatch(variant);
    if (prompts?.length) {
      return prompts.slice(0, 4).map((item, index) => ({
        ...item,
        Icon: item.Icon || FALLBACK_ICONS[index % FALLBACK_ICONS.length],
      }));
    }
    return variant === "room" ? ROOM_START : AGENT_START;
  }, [phase, draft, prompts, variant]);

  const heading =
    phase === "draft" ? "继续完善草稿" : phase === "followup" ? "接着可以这样问" : "可以从这里开始";

  return (
    <section className="mw-prompt-chips" aria-label={heading}>
      <div className="mw-prompt-chips-row" role="list">
        {items.map((item) => {
          const Icon = item.Icon || Sparkles;
          return (
            <button
              key={`${phase}-${item.id}`}
              type="button"
              role="listitem"
              className="mw-prompt-chip"
              disabled={disabled}
              title={item.prompt}
              onClick={() => onPick(item.prompt)}
            >
              <Icon size={13} aria-hidden />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function startersToPrompts(
  starters: { label: string; prompt: string }[] | null | undefined,
): ComposerPrompt[] | null {
  if (!starters?.length) return null;
  return starters.map((starter, index) => ({
    id: `starter-${index}`,
    label: starter.label,
    prompt: starter.prompt,
  }));
}
