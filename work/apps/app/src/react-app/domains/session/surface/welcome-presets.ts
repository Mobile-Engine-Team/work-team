/**
 * MobileWork welcome-hero presets — scene tabs + per-scene content, mirroring the
 * 中移信息设计规范 hi-fi 首页 board (MasterGo §内容) and
 * MobileWork_Prototype/desktop.html.
 *
 * Each scene is a "prompts" scene (日常办公 / 代码开发 / 设计创意): quick-action
 * tags that fill the composer.
 *
 * Icons are lucide components matching the hi-fi line-icons, or a PNG asset URL
 * (apps/desktop/resources/icons, via the `@composer-icons` alias) rendered as a
 * currentColor mask; the hero renders them at 16px in the scene tabs and
 * quick-action chips.
 */

import dataAnalysisIcon from "@composer-icons/data-analysis.png";
import deepResearchIcon from "@composer-icons/deep-research.png";
import designIcon from "@composer-icons/design.png";
import financeExpertIcon from "@composer-icons/finance-expert.png";
import iconDesignIcon from "@composer-icons/icon-design.png";
import ideaIcon from "@composer-icons/idea.png";
import netIcon from "@composer-icons/net.png";
import photoIcon from "@composer-icons/photo.png";
import pptIcon from "@composer-icons/ppt.png";
import smartInspectIcon from "@composer-icons/smart-inspect.png";
import shoppingCartIcon from "@composer-icons/shoppers.png";



import {
  Briefcase,
  CalendarDays,
  Code2,
  type LucideIcon,
  Mail,
  Network,
  NotebookPen,
  ScrollText,
  Wand2,
  Workflow,
} from "lucide-react";

/** Lucide 组件或 PNG 资源 URL（以 currentColor mask 渲染，跟随文字颜色）。 */
export type WelcomeIcon = LucideIcon | string;

/**
 * A quick-action chip. When `skills` is set, clicking the chip both fills the
 * composer with `prompt` and selects those built-in skills (each inserted as a
 * `[skill <name>]` token, multi-select); each entry is the on-disk skill id /
 * 文件夹名 under resources/presets/skills, which equals the engine's skill name.
 *
 * When `expert` is set, clicking the chip summons the preset 专家 (by slug) as
 * the session's lead agent before prefilling `prompt` — same effect as 召唤 in
 * the 专家工作区. When `team` is set, the same for a 专家团.
 */
export type WelcomeAction = {
  icon: WelcomeIcon;
  label: string;
  prompt: string;
  skills?: string[];
  /** Single expert slug under resources/presets/experts. */
  expert?: string;
  /** Expert team slug under resources/presets/teams. */
  team?: string;
  /** listPresetTeams 失败时的团长 id 回退（与 teams/manifest.json 对齐）。 */
  teamPrimaryAgentId?: string;
  /**
   * 点击胶囊时随 prompt 一起放入输入框的内置附件（构建期内联的原始内容，
   * 渲染层转成 File 走正常上传链路）。
   *
   * 当前无 action 配置 attachment（政企拓客的阿里巴巴客户树 JSON 已于
   * 2026-09 移除，数据改由专家团运行时自行检索）。字段与上传链路保留：
   * 预留给后续需要内置数据投喂的胶囊（如门户导出数据）复用，勿当死代码删除。
   */
  attachment?: {
    name: string;
    content: string;
    mimeType: string;
  };
};

export type WelcomeScene = {
  kind: "prompts";
  key: string;
  icon: WelcomeIcon;
  label: string;
  actions: WelcomeAction[];
};

export const WELCOME_SCENES: WelcomeScene[] = [
  {
    kind: "prompts",
    key: "office",
    icon: Briefcase,
    label: "日常办公",
    actions: [
    //   { icon: Gavel, label: "招投标", prompt: "帮我解析这份招标文件。"},
      { icon: CalendarDays, label: "日程管理", prompt: "帮我整理日程并排定优先级。可以直接上传日程表、会议通知等文件（Excel/Word/文本均可），将根据文件内容生成对应日程。", skills: ["workday-calendar"] },
      { icon: NotebookPen, label: "会议纪要", prompt: "把这段会议记录整理成结构化纪要与待办清单。", skills: ["meeting-and-brief"] },
      { icon: Mail, label: "邮件处理", prompt: "帮我起草一封专业的工作邮件。",skills:["email-official"]},
      { icon: ScrollText, label: "文稿写作", prompt: "帮我起草一份公文（请说明文种与主要内容）。", skills: ["chinese-official-writing"] },
    ],
  },
  {
    kind: "prompts",
    key: "code",
    icon: Code2,
    label: "代码开发",
    // 子胶囊对应专家工作区内置的技能：点击即在输入框填好提示词并选中对应技能。
    actions: [
      { icon: Code2, label: "代码工作流", prompt: "帮我实现这个需求：先规划、再实现，然后验证与测试。", skills: ["sdd"] },
      { icon: Workflow, label: "CI/CD 流水线", prompt: "帮我用 GitHub Actions 搭建并调试 CI/CD 流水线（测试、构建、部署、发布）。", skills: ["github"] },
      { icon: Network, label: "架构图绘制", prompt: "帮我绘制这个系统的架构图 / 流程图。", expert: "mermaid-diagram-expert" },
      { icon: Wand2, label: "技能管理", prompt: "帮我创建一个新的技能（Skill），并打包成可上传的归档。", skills: ["mobilework-skill-creator"] },
      { icon: Code2, label: "AI Coding", prompt: "帮我编写高质量的代码实现，包含完整的逻辑、错误处理和注释。", skills: ["dev-expert"] },
    ],
  },
  {
    kind: "prompts",
    key: "design",
    icon: designIcon,
    label: "设计创意",
    actions: [
      // 点击 AI PPT：默认选中内置 ai-ppt-generation（包体见 resources/presets/skills）。
      { icon: pptIcon, label: "AI PPT", prompt: "请把我提供的资料制作成一套 PPT 演示文稿。", skills: ["ai-ppt-generation"] },
      { icon: netIcon, label: "网站开发", prompt: "帮我设计并开发一个响应式网站，包含页面布局、导航结构、内容模块和交互效果，输出完整的设计方案和HTML/CSS/JS实现代码。", skills: ["web-design-layout"] },
      { icon: photoIcon, label: "海报设计", prompt: "帮我设计一张活动宣传海报，包含主视觉构图、配色方案、排版布局和文案创意，输出设计规范和HTML预览。", skills: ["poster-skill"] },
      { icon: ideaIcon, label: "创意构思", prompt: "帮我就给定的主题进行创意发散，输出多个不同角度的产品概念方案，包含用户场景、核心功能和差异化亮点。" ,skills:["brainstorm-with-file"] },
      { icon: iconDesignIcon, label: "图标设计", prompt: "帮我设计一套移动端 App 的图标系统，包含导航、操作和状态图标，输出 SVG 代码和视觉规范。", skills: ["mobile-icon-system-design"] },
    ],
  },
  {
    kind: "prompts",
    key: "data-analysis",
    icon: dataAnalysisIcon,
    label: "深度洞察",
    // 点击胶囊即召唤对应内置专家团（resources/presets/teams）并预填提示词；
    // 默认 prompt 与交付方各团队目录下 prompt.txt 保持一致。
    actions: [
      { icon: deepResearchIcon, label: "深度研究", prompt: "AI Agent产品对比研究：对Codex、Claude Code与WorkBuddy进行清晰对比，从核心功能、易用性、定价、实际案例和优劣势入手，以故事线形式呈现选型逻辑，形成2026年AI Agent实用决策报告，结构清晰、洞察明确", team: "deepinsight-mw", teamPrimaryAgentId: "deepinsight-dispatcher" },
    //   {
    //     icon: zhengqiVisitIcon,
    //     label: "政企拓客",
    //     prompt: "帮我生成阿里巴巴的谈参高拜报告",
    //     team: "zhengqi-visit-intel",
    //   },
      { icon: smartInspectIcon, label: "智慧巡察", prompt: "帮我分析巡查材料，识别现场风险并生成巡查报告", team: "deepinsight-zyzx-mw-light", teamPrimaryAgentId: "deepinsight-zyzx-light" },
      { icon: financeExpertIcon, label: "财经专家", prompt: "请对贵州茅台生成一份截至本次任务执行日的多维投资研究报告。请综合基本面、财务质量、产品与渠道、行业与竞争格局、估值、技术面、资金与市场表现、近期公告和新闻舆情进行分析。", team: "deeptrading-agent-team", teamPrimaryAgentId: "deeptrading-mw" },
      { icon: shoppingCartIcon, label: "商品推荐", prompt: "给自己买商务差旅轻薄本，推荐一些产品", team: "shoppers-pro", teamPrimaryAgentId: "shoppers-pro-team-lead" },
    ],
  },
];
