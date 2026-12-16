export type SidechatActionId = "fill-comment" | "fill-reply" | "fill-config" | "draft-task" | "draft-blueprint";

export type SidechatAction = {
  id: SidechatActionId;
  label: string;
};

export const SIDECHAT_FILL_COMMENT = "mw:sidechat-fill-comment";
export const SIDECHAT_FILL_COMPOSER = "mw:sidechat-fill-composer";

export function fillLeftComment(text: string) {
  window.dispatchEvent(new CustomEvent(SIDECHAT_FILL_COMMENT, { detail: { text } }));
}

export function fillLeftComposer(text: string) {
  window.dispatchEvent(new CustomEvent(SIDECHAT_FILL_COMPOSER, { detail: { text } }));
}

export function sidechatSuggestions(kind: string): { label: string; prompt: string }[] {
  if (kind === "room") {
    return ["结合本群所有关联任务，总结当前最紧迫的风险", "把刚才的讨论整理成待办任务草案", "起草一段发到群里的同步小结"].map(label=>({label,prompt:label}));
  }
  if (kind === "blueprint") {
    return [
      {
        label: "总结依赖风险",
        prompt: "根据当前蓝图，哪些前置依赖会影响交付？",
      },
    ];
  }
  if (kind === "issue" || kind === "archived-issue") {
    return [
      { label: "盖楼讨论太长，帮我提炼最新定稿要求与关键改动", prompt: "根据当前任务的讨论，提炼最新定稿要求与关键改动，并标明仍待确认的事项。" },
      { label: "核对交付是否落实讨论意见，并起草验收回复", prompt: "对照当前任务可见的交付和评论，核对是否落实讨论意见，有缺失的资料先说明，并起草验收回复。" },
      { label: "梳理这个任务的上下游影响", prompt: "根据当前可见资料梳理这个任务的上下游影响；未找到的依赖或交付信息请明确说明。" },
    ];
  }
  return [
    { label: "起草跟进回复", prompt: "起草一条可直接发送的跟进回复" },
    { label: "梳理分歧口径", prompt: "梳理会话分歧并给出拍板口径" },
  ];
}

