/** Demo triggers for 伴随助手 write-back. Prefer these when the prompt matches; otherwise fall through to /side-work. */

export type SidechatKind = "issue" | "room" | "agent-chat" | "workbench" | "blueprint" | "archived-issue";

export type SidechatActionId =
  | "fill-comment"
  | "fill-reply"
  | "apply-blueprint-demo"
  | "undo-blueprint"
  | "publish-blueprint"
  | "open-planning";

export type SidechatAction = {
  id: SidechatActionId;
  label: string;
  tone?: "primary" | "secondary";
};

export type SidechatDemoReply = {
  answer: string;
  draft?: string;
  actions?: SidechatAction[];
  toast?: string;
  applyBlueprint?: boolean;
};

export const SIDECHAT_FILL_COMMENT = "mw:sidechat-fill-comment";
export const SIDECHAT_FILL_COMPOSER = "mw:sidechat-fill-composer";

export function fillLeftComment(text: string) {
  window.dispatchEvent(new CustomEvent(SIDECHAT_FILL_COMMENT, { detail: { text } }));
}

export function fillLeftComposer(text: string) {
  window.dispatchEvent(new CustomEvent(SIDECHAT_FILL_COMPOSER, { detail: { text } }));
}

const taskDecisionDraft = `综合盖楼讨论，定版如下：

1. 策略选择：弱网场景优先「短退避 + 幂等重试」，不做长连接强制保活。
2. 研发约束：同一请求只落一条上传记录；断网恢复后禁止重复建单。
3. 测试基线：慢速网络、飞行模式切换、连续重试三次均需回归。

请各位按此口径推进；有异议请在本评论下直接回复，否则按该拍板执行。`;

const roomReplyDraft = `收到。我这边按最新结论推进：
- 弱网重连按「完成即可」提前介入联调
- ENG-105 截止调整到 12/14
- 评论区拍板口径已同步

有阻塞随时 @ 我。`;

function includesAny(text: string, keys: string[]) {
  return keys.some((key) => text.includes(key));
}

export function matchSidechatDemo(kind: SidechatKind, prompt: string): SidechatDemoReply | null {
  const q = prompt.trim();
  if (!q) return null;

  if (kind === "blueprint") {
    if (includesAny(q, ["截止", "12月14", "完成即可", "联调", "重连", "ENG-105", "ENG-104", "排期", "提前介入"])) {
      return {
        applyBlueprint: true,
        answer:
          "已更新草稿并在左侧画布标出变更差异：\n\n1. 修改节点截止日期为 12月14日；\n2. 将相关前置连线门槛调整为「完成即可」。\n\n注意：正式任务字段在发布前不会被提前修改。",
        actions: [
          { id: "undo-blueprint", label: "撤销本次 AI 调整", tone: "secondary" },
          { id: "publish-blueprint", label: "查看变更并发布", tone: "primary" },
        ],
      };
    }
    if (includesAny(q, ["规划", "完整方案", "高级"])) {
      return {
        answer: "如需按范围勾选建议并批量采纳，可打开完整规划面板。也可以继续用自然语言描述要调整的节点与依赖。",
        actions: [{ id: "open-planning", label: "打开完整规划面板", tone: "primary" }],
      };
    }
    return {
      answer:
        "可以描述你想改的节点、截止日期或依赖门槛。例如：\n「把核心通信层重连改造的截止日期调到 12月14日，并把前置连线改为完成即可」",
    };
  }

  if (kind === "issue" || kind === "archived-issue") {
    if (includesAny(q, ["盖楼", "分歧", "拍板", "梳理", "定版", "评论"])) {
      return {
        answer:
          "我已阅读任务讨论记录，整理出核心共识：策略选择、研发约束、测试基线。下面是一段可直接发到评论区的定版拍板回复。",
        draft: taskDecisionDraft,
        actions: [{ id: "fill-comment", label: "填入左侧评论框", tone: "primary" }],
      };
    }
    if (includesAny(q, ["进展", "总结", "状态"])) {
      return {
        answer: "基于当前任务属性与最近动态，整理了一段进展说明，可填入评论区后微调再发。",
        draft:
          "进展同步：前置讨论结论已对齐，弱网重连方案按「短退避 + 幂等重试」推进；待补齐回归基线后即可进入联调。",
        actions: [{ id: "fill-comment", label: "填入左侧评论框", tone: "primary" }],
      };
    }
  }

  if (kind === "room" || kind === "agent-chat" || kind === "workbench") {
    if (includesAny(q, ["起草回复", "插入回复", "帮我回", "回复一下", "跟进"])) {
      return {
        answer: "已根据当前会话上下文起草一条跟进回复，可填入左侧输入框后核对再发送。",
        draft: roomReplyDraft,
        actions: [{ id: "fill-reply", label: "填入左侧输入框", tone: "primary" }],
      };
    }
    if (includesAny(q, ["梳理", "总结", "分歧", "拍板"])) {
      return {
        answer: "已梳理会话里的主要分歧与共识，生成可直接粘贴的跟进回复。",
        draft: roomReplyDraft,
        actions: [{ id: "fill-reply", label: "填入左侧输入框", tone: "primary" }],
      };
    }
  }

  return null;
}

export function sidechatSuggestions(kind: SidechatKind): { label: string; prompt: string }[] {
  if (kind === "blueprint") {
    return [
      {
        label: "调整截止与前置",
        prompt: "把核心通信层重连改造截止调到12月14日，前置连线改为完成即可",
      },
      { label: "打开完整规划", prompt: "打开完整规划面板" },
    ];
  }
  if (kind === "issue" || kind === "archived-issue") {
    return [
      { label: "起草拍板回复", prompt: "梳理长楼分歧并起草拍板回复" },
      { label: "总结任务进展", prompt: "总结一下当前任务进展" },
    ];
  }
  return [
    { label: "起草跟进回复", prompt: "起草一条可直接发送的跟进回复" },
    { label: "梳理分歧口径", prompt: "梳理会话分歧并给出拍板口径" },
  ];
}

export function sidechatContextLabel(kind: SidechatKind): string {
  if (kind === "blueprint") return "蓝图上下文";
  if (kind === "issue" || kind === "archived-issue") return "任务上下文";
  if (kind === "workbench") return "Work 上下文";
  if (kind === "agent-chat") return "智能体会话";
  return "会话上下文";
}
