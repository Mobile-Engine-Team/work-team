import { ArrowUpRight, BarChart3, Bot, FileSearch, GitBranch } from "lucide-react";

export function HomePrompts({ projectTitle, onPick }: {
  projectTitle?: string;
  onPick: (prompt: string) => void;
}) {
  const project = projectTitle ? `「${projectTitle}」` : "当前团队各项目";
  const prompts = [
    { tone: "ask", category: "查进展与风险", title: "生成实时进度看板并看清卡点", prompt: `查看${project}的整体进度，列出当前阻塞和待验收任务。`, Icon: BarChart3 },
    { tone: "collab", category: "@ 同事与智能体拉群", title: "拉同事与专职智能体并肩敲定方案", prompt: "帮我梳理当前最值得推进的事项，并建议可以邀请哪些同事和专职智能体一起协作。", Icon: Bot },
    { tone: "plan", category: "拆任务与蓝图", title: "拆解上下游分工并排好交付要求", prompt: "把我接下来描述的方案拆成带负责人和执行者的任务清单，并排好依赖顺序。", Icon: GitBranch },
    { tone: "review", category: "工具执行与确认", title: "调用团队共享工具查资料或整理纪要", prompt: "总结我参与的最近群聊中已定的结论与未决项，生成对齐纪要。", Icon: FileSearch },
  ];

  return <section className="wb-home-prompts" aria-label="常用提问提示">
    <header className="wb-home-prompts-head">
      <strong>你可以这样问团队助手</strong>
      <span>{projectTitle && "已结合当前活跃项目动态推荐 · "}点击填入输入框</span>
    </header>
    <div className="wb-home-prompts-grid">
      {prompts.map(({tone, category, title, prompt, Icon}, index) => (
        <button key={tone} type="button" className={`wb-home-prompt wb-home-prompt-${tone}`}
          data-guide-target={index === 0 ? "suggest-fill" : undefined} onClick={() => onPick(prompt)}>
          <span className="wb-home-prompt-tag"><Icon size={13}/>{category}</span>
          <ArrowUpRight className="wb-home-prompt-arrow" size={14} aria-hidden="true"/>
          <strong>{title}</strong>
          <span className="wb-home-prompt-example">“{prompt}”</span>
        </button>
      ))}
    </div>
  </section>;
}
