/** @jsxImportSource react */
import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";

import { cn } from "@/lib/utils";
import { SolidButton, StatusBadge } from "./workspace-ui";

/* ── Hi-fi mock values — dropdowns show only the option visible in the design ─ */

const PAGE_CANVAS_BG = "#f6f9ff";

/** 设计建议内卡片 — hi-fi 浅灰底 */
const DESIGN_TIP_CARD_BG = "#fcfdff";
const CARD_BORDER = "1px solid var(--mw-gray-7)";

/** 推荐模板卡片 — 自上而下淡紫渐变，约 40% 处过渡为白 */
const RECOMMEND_TEMPLATE_GRADIENT = "linear-gradient(180deg, #EDE4FF 0%, #FFFFFF 40%)";

const SCENARIO_OPTIONS = ["会议纪要沉淀", "知识库问答", "FAQ 生成", "周报整理", "新员工培训"] as const;

const TOOL_OPTIONS = [
  { key: "doc-summary", label: "文档总结" },
  { key: "web-scrape", label: "网页抓取" },
  { key: "table", label: "表格处理" },
  { key: "code", label: "代码执行" },
  { key: "search", label: "搜索检索" },
  { key: "chart", label: "图表输出" },
] as const;

const CONNECTOR_OPTIONS = [
  "飞书文档",
  "企业微信知识库",
  "钉钉待办",
  "Notion",
  "开放搜索 MCP",
  "Jira",
] as const;

const KNOWLEDGE_OPTIONS = [
  { key: "product", label: "产品文档库" },
  { key: "meeting", label: "会议纪要库" },
  { key: "competitor", label: "竞品分析库" },
  { key: "training", label: "培训知识库" },
] as const;

const PRIORITY_CALLS = [
  { name: "飞书文档", desc: "同步正文与目录" },
  { name: "企业微信知识库", desc: "发布 FAQ" },
  { name: "Notion", desc: "沉淀项目页面" },
];

const CREATION_STEPS = [
  { title: "定义角色", desc: "明确专家名称、专业边界和输出定位。" },
  { title: "绑定能力", desc: "为它选择模型、工具、连接器和知识库。" },
  { title: "校验风险", desc: "确认云端执行、写操作和共享范围。" },
];

const DESIGN_TIPS = [
  {
    title: "提示词不要过长",
    body: "把方法论拆成步骤，比一大段背景描述更稳定，也更容易后期维护。",
  },
  {
    title: "连接器按最小范围授权",
    body: "先给只读能力，再按任务需要追加发送、写入或同步权限。",
  },
  {
    title: "先在本地调试，再开放云端",
    body: "这样更容易发现知识绑定和工具链问题，也更利于控制成本。",
  },
];

const STRATEGY_OPTIONS = [
  {
    key: "cloud",
    title: "允许云端执行",
    desc: "桌面离线后仍可在云端运行，适合长任务与定时任务。",
  },
  {
    key: "confirm",
    title: "敏感写操作需确认",
    desc: "发送消息、覆盖文档、外部同步前弹出确认。",
  },
  {
    key: "share",
    title: "允许团队共享",
    desc: "发布后可被同空间用户直接选择调用。",
  },
] as const;

const DEFAULT_SYSTEM_PROMPT =
  "你是一名企业知识运营专家。优先目标是把零散输入整理为结构清晰、可复用、可传播的知识资产。工作方式：1. 判断输入属于会议、制度、FAQ、项目纪要还是培训资料；2. 提炼结论、待办、风险、责任人；3. 输出适合知识库发布的标题、摘要、正文和标签；4. 对模糊或高风险内容加上确认提示；5. 需要调用外部连接器时先说明用途。";

const DEFAULT_INTRO =
  "擅长汇总企业内部知识、沉淀会议结论、生成 FAQ、同步知识库目录，并根据不同角色输出适配版本。";

const DEFAULT_OPENING =
  "我可以帮你把会议纪要、制度文件、快速FAQ 和项目资料整理成结构化知识，并同步到指定知识库";

const selectClass =
  "h-9 w-full rounded-[3px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-2)] outline-none focus:border-[var(--mw-brand)]";

const inputClass =
  "h-9 w-full rounded-[3px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-3 text-[14px] leading-[22px] text-[var(--mw-gray-2)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]";

const textareaClass =
  "w-full resize-y rounded-[3px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-3 py-2 text-[14px] leading-[22px] text-[var(--mw-gray-2)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)]";

const compactBtn =
  "flex h-8 items-center justify-center gap-1.5 rounded-[4px] px-3 text-[14px] leading-[22px] transition-colors";

function MockSelect({ value }: { value: string }) {
  return (
    <select className={selectClass} value={value} onChange={() => undefined}>
      <option value={value}>{value}</option>
    </select>
  );
}

function FormLabel({ children }: { children: string }) {
  return <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">{children}</span>;
}

function SectionCard({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-6">
      <div className="mb-5 flex flex-col gap-1">
        <h2 className="text-[18px] leading-[26px] font-semibold text-[var(--mw-gray-1)]">{title}</h2>
        <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function PreviewBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-[6px] bg-[var(--mw-surface)] p-3" style={{ border: CARD_BORDER }}>
      <p className="text-[15px] leading-[24px] font-semibold text-[var(--mw-gray-1)]">{title}</p>
      <div className="mt-1.5 text-[15px] leading-[24px] text-[var(--mw-gray-2)]">{children}</div>
    </div>
  );
}

function CompactOutlineButton({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(compactBtn, "border border-[var(--mw-brand)] bg-[var(--mw-surface)] text-[var(--mw-brand)] hover:bg-[var(--mw-brand-50)]")}
    >
      {children}
    </button>
  );
}

function CompactGhostButton({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        compactBtn,
        "border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]",
      )}
    >
      {children}
    </button>
  );
}

/**
 * 新建专家 — hi-fi from 中移信息设计规范. White page canvas, form + preview +
 * guidance columns; preview avatar uses apps/desktop/resources/icons/zhi.png.
 */
export function CreateExpertPage() {
  const navigate = useNavigate();

  const [name, setName] = useState("企业知识运营专家");
  const [avatarCode, setAvatarCode] = useState("DAA");
  const [intro, setIntro] = useState(DEFAULT_INTRO);
  const [scenarios, setScenarios] = useState<Set<string>>(() => new Set());
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [tools, setTools] = useState<Set<string>>(() => new Set());
  const [connectors, setConnectors] = useState<Set<string>>(() => new Set());
  const [knowledge, setKnowledge] = useState<Set<string>>(() => new Set());
  const [strategies, setStrategies] = useState<Set<string>>(() => new Set());

  const category = "办公协同";
  const execLocation = "本地优先";

  const toggleSet = (setter: Dispatch<SetStateAction<Set<string>>>, key: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const previewPriorityCalls =
    connectors.size > 0 ? PRIORITY_CALLS.filter((p) => connectors.has(p.name)) : PRIORITY_CALLS;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ background: PAGE_CANVAS_BG }}>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-12 pt-6">
        <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-6">
          {/* Page header */}
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <h1 className="text-[20px] leading-7 font-medium text-[var(--mw-gray-1)]">新建专家</h1>
            <div className="flex items-center gap-2">
              <CompactGhostButton onClick={() => navigate("/experts/experts")}>返回专家中心</CompactGhostButton>
              <CompactOutlineButton onClick={() => navigate("/experts/experts")}>保存草稿</CompactOutlineButton>
              <SolidButton className="h-8 px-3 text-[14px]" onClick={() => navigate("/experts/experts")}>
                发布专家
              </SolidButton>
            </div>
          </div>

          {/* Canvas — hero + body scroll together */}
          <div className="flex flex-col gap-5">
            {/* Hero banner */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <img
                  src="/expert-title.png"
                  alt=""
                  className="mt-1 h-[18px] w-[18px] shrink-0 object-contain"
                />
                <div className="min-w-0 flex flex-col gap-0.5">
                  <p className="text-[18px] leading-[26px] font-semibold text-[var(--mw-gray-1)]">
                    把一个岗位能力配置成可用专家
                  </p>
                  <p className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
                    用角色、知识、连接器和输出规范定义一个真正可用的数字专家，而不是只写一句提示词。
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <CompactOutlineButton>从模板导入</CompactOutlineButton>
                <CompactOutlineButton>AI 生成草稿</CompactOutlineButton>
              </div>
            </div>

            {/* Three-column body — scrolls as one unit with the hero above */}
            <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_285px_240px]">
            {/* Left — form sections */}
            <div className="flex flex-col gap-5">
              <SectionCard title="基础定义" hint="先定义专家是谁，为谁服务，以及默认的工作方式。">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>专家名称</FormLabel>
                    <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>专家头像代号</FormLabel>
                    <input className={inputClass} value={avatarCode} onChange={(e) => setAvatarCode(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>所属类别</FormLabel>
                    <MockSelect value="办公协同" />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>默认模型</FormLabel>
                    <MockSelect value="DeepSeek V4" />
                  </label>
                </div>

                <label className="mt-4 flex flex-col gap-1.5">
                  <FormLabel>专家简介</FormLabel>
                  <textarea className={cn(textareaClass, "min-h-[80px]")} value={intro} onChange={(e) => setIntro(e.target.value)} />
                </label>

                <div className="mt-4 flex flex-col gap-2">
                  <FormLabel>适用场景</FormLabel>
                  <div className="flex flex-wrap gap-2">
                    {SCENARIO_OPTIONS.map((s) => {
                      const active = scenarios.has(s);
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() => toggleSet(setScenarios, s)}
                          className={cn(
                            "rounded-full border px-3 py-0.5 text-[14px] leading-[22px] transition-colors",
                            active
                              ? "border-[var(--mw-brand)] text-[var(--mw-brand)]"
                              : "border-[var(--mw-gray-7)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)]",
                          )}
                        >
                          {s}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="系统提示与输出规范" hint="把角色认知、做事步骤、风险边界和默认输出写清楚。">
                <label className="flex flex-col gap-1.5">
                  <FormLabel>系统提示词</FormLabel>
                  <textarea
                    className={cn(textareaClass, "min-h-[140px]")}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                  />
                  <span className="text-[12px] leading-5 text-[var(--mw-gray-4)]">
                    建议按&ldquo;身份、目标、工作流、边界、输出格式&rdquo;五段式写。
                  </span>
                </label>
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>输出格式</FormLabel>
                    <MockSelect value="结构化 Markdown" />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>默认模型</FormLabel>
                    <MockSelect value="专业严谨" />
                  </label>
                </div>
              </SectionCard>

              <SectionCard title="工具、连接器与知识绑定" hint="决定专家能调用什么，以及它依赖哪些上下文。">
                <div className="flex flex-col gap-1.5">
                  <FormLabel>可用工具链</FormLabel>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {TOOL_OPTIONS.map((t) => (
                      <label key={t.key} className="flex cursor-pointer items-center gap-2 text-[14px] text-[var(--mw-gray-2)]">
                        <input
                          type="checkbox"
                          checked={tools.has(t.key)}
                          onChange={() => toggleSet(setTools, t.key)}
                          className="size-4 accent-[var(--mw-brand)]"
                        />
                        {t.label}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="mt-5 flex flex-col gap-2">
                  <FormLabel>连接器 / MCP</FormLabel>
                  <div className="flex flex-wrap gap-2">
                    {CONNECTOR_OPTIONS.map((c) => {
                      const active = connectors.has(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() => toggleSet(setConnectors, c)}
                          className={cn(
                            "rounded-full border px-3 py-0.5 text-[14px] leading-[22px] transition-colors",
                            active
                              ? "border-[var(--mw-brand)] text-[var(--mw-brand)]"
                              : "border-[var(--mw-gray-7)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)]",
                          )}
                        >
                          {c}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-5 flex flex-col gap-1.5">
                  <FormLabel>绑定知识库</FormLabel>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {KNOWLEDGE_OPTIONS.map((k) => (
                      <label key={k.key} className="flex cursor-pointer items-center gap-2 text-[14px] text-[var(--mw-gray-2)]">
                        <input
                          type="checkbox"
                          checked={knowledge.has(k.key)}
                          onChange={() => toggleSet(setKnowledge, k.key)}
                          className="size-4 accent-[var(--mw-brand)]"
                        />
                        {k.label}
                      </label>
                    ))}
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="运行与发布策略" hint="控制专家的可见范围、默认执行位置和高风险行为。">
                <div className="flex flex-col gap-3">
                  {STRATEGY_OPTIONS.map((s) => {
                    const active = strategies.has(s.key);
                    return (
                      <button
                        key={s.key}
                        type="button"
                        onClick={() => toggleSet(setStrategies, s.key)}
                        className={cn(
                          "flex w-full flex-col gap-1 rounded-[6px] border p-4 text-left transition-colors",
                          active
                            ? "border-[var(--mw-brand)] bg-[var(--mw-brand-50)]"
                            : "border-[var(--mw-gray-7)] bg-[var(--mw-surface)] hover:border-[var(--mw-brand)]",
                        )}
                      >
                        <span className="text-[15px] leading-[24px] font-semibold text-[var(--mw-gray-1)]">
                          {s.title}
                        </span>
                        <span className="text-[13px] leading-[22px] text-[var(--mw-gray-3)]">{s.desc}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-5 grid grid-cols-2 gap-4">
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>默认执行位置</FormLabel>
                    <MockSelect value="本地优先" />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <FormLabel>发布范围</FormLabel>
                    <MockSelect value="仅自己" />
                  </label>
                </div>
              </SectionCard>
            </div>

            {/* Middle — preview (three blocks scroll together with the page) */}
            <aside className="flex flex-col gap-3">
              <div className="rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-4">
                <div className="flex items-start gap-3">
                  <img src="/expert-zhi.png" alt="" className="size-11 shrink-0 rounded-lg object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">
                      {name || "未命名专家"}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-[22px] text-[var(--mw-gray-3)]">
                      {category} · Kimi-K2.6 · {execLocation}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <StatusBadge tone="running">知识沉淀</StatusBadge>
                  <StatusBadge tone="installed">连接器已配置</StatusBadge>
                  <StatusBadge tone="reconnect">敏感确认开启</StatusBadge>
                </div>

                <div className="mt-3 flex flex-col gap-2.5">
                  <PreviewBlock title="默认开场方式">{DEFAULT_OPENING}</PreviewBlock>

                  <PreviewBlock title="优先调用">
                    <ul className="list-disc space-y-1 pl-4">
                      {previewPriorityCalls.map((p) => (
                        <li key={p.name}>
                          {p.name}：{p.desc}
                        </li>
                      ))}
                    </ul>
                  </PreviewBlock>

                  <PreviewBlock title="输出示例">
                    标题 / 摘要 / 关键结论 / 待办 / 风险 / 标签 / 发布建议
                  </PreviewBlock>
                </div>
              </div>

              <div className="rounded-[10px] p-4" style={{ background: RECOMMEND_TEMPLATE_GRADIENT, border: CARD_BORDER }}>
                <p className="text-[15px] leading-[24px] font-semibold text-[var(--mw-gray-1)]">推荐模板</p>
                <p className="mt-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
                  知识运营、项目 PM、数据分析、内容创作这 4 类模板最适合先复制再改。
                </p>
              </div>

              <div
                className="rounded-[10px] p-4"
                style={{ background: "linear-gradient(180deg, #EAF4FF 0%, #FFFFFF 45%)", border: CARD_BORDER }}
              >
                <p className="text-[15px] leading-[24px] font-semibold text-[var(--mw-gray-1)]">发布前检查</p>
                <p className="mt-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
                  确认系统提示词、连接器授权范围、知识库来源和默认输出格式都已定义完整。
                </p>
              </div>
            </aside>

            {/* Right — steps & tips */}
            <aside className="flex flex-col gap-3">
              <div className="rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-4">
                <h3 className="mb-3 text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">创建步骤</h3>
                <ol className="flex flex-col gap-3">
                  {CREATION_STEPS.map((step, i) => (
                    <li key={step.title} className="flex gap-3">
                      <span
                        className="flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold text-white"
                        style={{ background: "var(--mw-brand)" }}
                      >
                        {i + 1}
                      </span>
                      <div>
                        <p className="text-[15px] leading-[24px] font-medium text-[var(--mw-gray-1)]">{step.title}</p>
                        <p className="text-[13px] leading-[22px] text-[var(--mw-gray-3)]">{step.desc}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="rounded-[10px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-4">
                <h3 className="mb-3 text-[16px] leading-6 font-semibold text-[var(--mw-gray-1)]">设计建议</h3>
                <div className="flex flex-col gap-2.5">
                  {DESIGN_TIPS.map((tip) => (
                    <div
                      key={tip.title}
                      className="rounded-[6px] p-3"
                      style={{ background: DESIGN_TIP_CARD_BG, border: CARD_BORDER }}
                    >
                      <p className="text-[15px] leading-[24px] font-medium text-[var(--mw-gray-1)]">{tip.title}</p>
                      <p className="mt-1 text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{tip.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            </aside>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}
