/**
 * Built-in MobileWork presets — skills, connectors, experts, expert teams, and
 * automation templates. These seed each module's catalog. User-installed /
 * enabled state lives per-account in the scoped JSON store; these are the
 * read-only defaults the UI starts from.
 *
 * Connector set follows mobilework-todo-list §8.4 (generic MVP connectors);
 * Tencent-specific connectors from the prototype are deferred to V2.
 */

import type { PresetMcpSecret } from "../auth/mobilework-client";
import type { McpLifecycleState } from "../../../app/mcp-states";

export type SkillPreset = {
  id: string;
  name: string;
  category: string;
  source: string;
  description: string;
  trustLevel: "official" | "verified" | "third_party";
  allowedTools: string[];
  defaultEnabled: boolean;
  /**
   * custom 快照来源标记（技能来源打标体系，仅供显示名回退与来源回溯）：
   * - user_import=用户上传导入（上传完成时打标）；
   * - market=商城安装（安装写入 custom 时打标；对账对无标记且带 assetId 的存量条目补标）；
   * - expert=专家/专家团包携带（召唤完成时打标；对账按包清单命中补标）；
   * - 缺省=agent 落盘/对账回填/存量（无来源）。
   * 用户显式动作（user_import/market）一旦写入，expert 打标与对账补标不得覆盖。
   *
   * 注意：本字段（含 assetId）是后补标记，历史存量数据没有，**不得**用作技能分类/归属的
   * 判断依据——以它为判据会把存量技能错分。技能分类一律走「排除法」：registry 的
   * installed/installFailed + manifest 预设技能清单 + 按需核心 id（见 tabs-skills.tsx 的
   * filterInstalledTabSkills）。origin/assetId 只允许用于显示名回退，以及随包技能的
   * 「用户主动安装」补救判断，不得作为主判据。
   */
  origin?: "user_import" | "market" | "expert";
  /** origin="expert" 时携带的来源包标识（专家 id / 专家团 slug / 云端统一存储包目录名）。 */
  originRef?: string;
  /** 市场资产 id（registry custom 快照的市场归属标记，市场安装流程写入；不得用作技能分类判据）。 */
  assetId?: string;
};

export const BUILTIN_SKILLS: SkillPreset[] = [
  { id: "doc-gen", name: "文档生成", category: "文档生成", source: "系统预置", description: "生成 Word / Markdown 报告，自动排版与目录。", trustLevel: "official", allowedTools: ["write", "edit"], defaultEnabled: true },
  { id: "excel", name: "表格分析", category: "研究分析", source: "系统预置", description: "Excel 处理与自动化报表，数据透视与图表。", trustLevel: "official", allowedTools: ["bash", "write"], defaultEnabled: true },
  { id: "ppt", name: "PPT 制作", category: "文档生成", source: "系统预置", description: "根据大纲与素材自动生成演示文稿。", trustLevel: "official", allowedTools: ["write"], defaultEnabled: true },
  { id: "poster", name: "海报生成", category: "设计创意", source: "系统预置", description: "按主题与文案生成营销海报图片。", trustLevel: "official", allowedTools: ["write"], defaultEnabled: false },
  { id: "file-organize", name: "文件批量整理", category: "办公协同", source: "系统预置", description: "批量重命名、格式转换与归档整理。", trustLevel: "official", allowedTools: ["bash"], defaultEnabled: true },
  { id: "web-scrape", name: "网页抓取", category: "研究分析", source: "系统预置", description: "网页抓取与浏览器自动化，提取结构化数据。", trustLevel: "official", allowedTools: ["webfetch", "bash"], defaultEnabled: true },
  { id: "pdf", name: "PDF 处理", category: "文档生成", source: "系统预置", description: "PDF 合并、拆分、提取文本与表格。", trustLevel: "official", allowedTools: ["bash"], defaultEnabled: false },
  { id: "data-viz", name: "数据分析与可视化", category: "研究分析", source: "系统预置", description: "数据清洗、统计分析与图表可视化。", trustLevel: "official", allowedTools: ["bash", "write"], defaultEnabled: true },
  { id: "meeting-notes", name: "会议纪要整理", category: "办公协同", source: "系统预置", description: "将会议记录整理为结构化纪要与待办。", trustLevel: "official", allowedTools: ["write"], defaultEnabled: true },
  { id: "web-search", name: "网络搜索", category: "研究分析", source: "系统预置", description: "联网搜索并汇总检索结果。", trustLevel: "official", allowedTools: ["mobilework_search"], defaultEnabled: true },
  { id: "deep-research", name: "深度研究", category: "研究分析", source: "系统预置", description: "适用于产品、战略、情报研究的多源深度调研。", trustLevel: "official", allowedTools: ["mobilework_search", "webfetch", "write"], defaultEnabled: true },
  { id: "email-assistant", name: "邮件助手", category: "办公协同", source: "系统预置", description: "起草、整理与发送邮件，对接通知渠道。", trustLevel: "verified", allowedTools: ["write"], defaultEnabled: true },
];

export type ConnectorPreset = {
  id: string;
  name: string;
  category: string;
  icon: string;
  description: string;
  authType: "oauth" | "apikey" | "webhook" | "none";
  defaultConnected: boolean;
  /** 连接器分组：内部连接 / 外部连接。未声明时按 preset 来源推断。 */
  group?: "internal" | "external";
  /** 同组内展示顺序（越小越靠前），来自预置 JSON 的 displayOrder。 */
  displayOrder?: number;
  /** 公众目录 connector-icons/ 下面的图标文件名（如 "tyc-mcp.png"）。 */
  iconFile?: string;
  /** User-editable secrets/placeholders the MCP server template needs ({{key}}). */
  secrets?: PresetMcpSecret[];
  /** Real MCP server definition registered into opencode.jsonc on connect. */
  mcp?: {
    type: "local" | "remote";
    command?: string[];
    url?: string;
    /** Remote MCP transport protocol: HTTP+SSE or Streamable HTTP. */
    transport?: "sse" | "streamable-http";
    headers?: Record<string, string>;
    environment?: Record<string, string>;
    timeout?: number;
    /** remote OAuth 预注册客户端凭据。部分服务（如 Figma）禁用动态注册(DCR 返回 403)，
     *  需在此填服务方提供的 clientId/clientSecret 才能授权。 */
    oauth?: { clientId?: string; clientSecret?: string; scope?: string };
  };
  /** 预置的「基础设置」默认值（静态/动态请求头），用户未自定义前作为回落。 */
  defaultBaseSettings?: McpBaseSettings;
};

/** 一条静态自定义请求头（键值对，连接时原样写入 MCP 配置的 headers）。 */
export type McpStaticHeader = { name: string; value: string };

/**
 * 动态请求头配置（协议无关）。启用后由本地 MCP 签名代理按 `protocol` 对应的
 * 算法，用 `values`（如聚智的 appId / appKey / capabilityName）逐请求重新签名。
 * 协议字段定义见 dynamic-header-protocols.ts；新增协议只需在该注册表 + 桌面
 * 签名代理各加一条，无需改动本类型。
 */
export type McpDynamicHeaderConfig = {
  enabled: boolean;
  /** 协议 id，如 "juzhi"。 */
  protocol: string;
  /** 协议字段取值（键来自协议注册表的 fields[].key）。 */
  values: Record<string, string>;
};

/** MCP 工具「基础设置」：自定义请求头（静态 + 动态聚智签名）。仅对 remote MCP 生效。 */
export type McpBaseSettings = {
  /**
   * 自定义请求头总开关。并非每个 MCP 都需要请求头，用户显式打开后才展示/下发
   * 静态与动态请求头。语义：
   *   - `undefined` —— 兼容旧数据 / 预置默认（defaultBaseSettings，如知识问答），
   *     视为「按内容生效」（有静态头或动态启用即应用）。
   *   - `false` —— 用户显式关闭，静态/动态请求头一律不下发（但保留已填值备用）。
   *   - `true` —— 用户显式开启。
   */
  enabled?: boolean;
  staticHeaders?: McpStaticHeader[];
  dynamic?: McpDynamicHeaderConfig;
};

/** 连接器缓存 overlay 中每条记录携带的可变状态。 */
export type ConnectorOverride = {
  connected?: boolean;
  enabled?: boolean;
  custom?: ConnectorPreset;
  secrets?: Record<string, string>;
  /** MCP 基础设置：自定义请求头（静态 + 动态聚智）。见 resolveMcpServer 注入。 */
  baseSettings?: McpBaseSettings;
  /** MCP 四态生命周期状态，由 connectMcp / disconnectMcp 维护。 */
  lifecycleState?: McpLifecycleState;
};

export const BUILTIN_CONNECTORS: ConnectorPreset[] = [
  { id: "http-webhook", name: "通用 HTTP / Webhook", category: "通知", icon: "🔔", description: "向任意 Webhook 推送通知或触发外部流程。", authType: "webhook", defaultConnected: false, group: "external" },
  { id: "imap-smtp", name: "IMAP / SMTP 邮箱", category: "邮件", icon: "📧", description: "通用邮件收发，支持主流邮箱服务。", authType: "apikey", defaultConnected: false, group: "external" },
  { id: "notion", name: "Notion 文档", category: "文档", icon: "📄", description: "读写 Notion 页面与数据库，文档协作。", authType: "oauth", defaultConnected: false, group: "external", mcp: { type: "remote", url: "https://mcp.notion.com/mcp" } },
  { id: "feishu-doc", name: "飞书文档", category: "文档", icon: "📋", description: "读写飞书云文档与多维表格。", authType: "oauth", defaultConnected: false, group: "external" },
  { id: "github", name: "GitHub", category: "项目管理", icon: "🐙", description: "访问代码仓库、Issue 与 Pull Request。", authType: "oauth", defaultConnected: false, group: "external", mcp: { type: "local", command: ["npx", "-y", "@modelcontextprotocol/server-github"] } },
  { id: "local-sqlite", name: "本地数据库", category: "数据库", icon: "🗄️", description: "SQLite / PostgreSQL 只读查询。", authType: "none", defaultConnected: false, group: "external" },
];

export type ExpertPreset = {
  id: string;
  name: string;
  avatar: string;
  avatarColor: string;
  role: string;
  industry: string;
  description: string;
  skills: string[];
  connectors: string[];
  outputs: string[];
  persona: string;
  methodology: string;
};

// Experts are now shipped as bundled OpenCode agent definitions in the
// installer (resources/presets/experts) and loaded via listPresetExperts().
// The legacy mock experts are intentionally cleared.
export const BUILTIN_EXPERTS: ExpertPreset[] = [];

export type ExpertTeamPreset = {
  id: string;
  name: string;
  leader: string;
  members: string[];
  flow: string[];
  description: string;
  tags: string[];
};

// Expert teams are now shipped as full multi-agent OpenCode packages bundled in
// the installer (resources/presets/teams) and loaded via listPresetTeams().
// The legacy mock teams are intentionally cleared.
export const BUILTIN_EXPERT_TEAMS: ExpertTeamPreset[] = [];

export type AutomationTemplate = {
  id: string;
  /** Lucide icon key (mapped to a component in the automation UI). */
  icon: "news" | "film" | "report" | "history" | "meeting" | "todo" | "policy";
  /** Category accent — tile background + glyph color (中移信息设计规范 hi-fi). */
  iconBg: string;
  iconColor: string;
  name: string;
  description: string;
  prompt: string;
  schedule: string;
};

// 需求规格说明书 §4.4.2 内置模板（6 个）。标题/指令/执行时间与需求逐条对齐。
export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  { id: "weekly-report", icon: "report", iconBg: "#F1EFFE", iconColor: "#9483FF", name: "每周工作周报", description: "梳理本周仓库中的 PR 与 Issue，输出结构化周报。", prompt: "梳理本周仓库中的 PR 与 Issue 情况，包括新增、已关闭及重点讨论。输出一份周报，涵盖主要进展、关键变更和待关注事项。", schedule: "每周 周五 17:00" },
  { id: "daily-ai-news", icon: "news", iconBg: "#FFEEEF", iconColor: "#E45C64", name: "每日 AI 新闻推送", description: "关注当天 AI 领域重要动态，侧重 AI coding 与具身智能。", prompt: "关注当天AI领域的重要动态，侧重AI coding与具身智能方向。筛选3-5条有价值的信息，简要说明事件内容及值得关注的原因。", schedule: "每日 9:00" },
  { id: "today-in-history", icon: "history", iconBg: "#E3F8FE", iconColor: "#27D3EE", name: "历史上的今天", description: "从科技、电影、音乐等领域挑一件有趣的事讲讲来龙去脉。", prompt: "历史上的今天发生过什么有趣的事?从科技、电影、音乐等领域中挑一个，讲讲它的来龙去脉吧。控制在200-300字左右。", schedule: "每日 9:00" },
  { id: "daily-todo", icon: "todo", iconBg: "#FFEFE8", iconColor: "#FD9357", name: "每日待办事项梳理汇总", description: "整理当日/昨日/新增工作，区分优先级生成待办清单。", prompt: "整理当日计划工作、昨日未完成事项、临时新增工作，区分紧急 / 普通优先级，生成结构化待办清单，标注每项工作核心目标与预估耗时。", schedule: "每日 8:30" },
  { id: "weekly-meeting-recap", icon: "meeting", iconBg: "#ECFCF4", iconColor: "#22CE76", name: "每周会议纪要整理复盘", description: "汇总本周会议结论与任务，输出精简复盘文档。", prompt: "汇总本周所有线上线下会议的讨论内容、达成结论、分配任务与对应截止时间，提炼待落地行动项，剔除冗余闲聊内容，输出精简版会议复盘文档。", schedule: "每周 周日 16:00" },
  { id: "policy-brief", icon: "policy", iconBg: "#E4F7FF", iconColor: "#1890FF", name: "行业标准政策同步简报", description: "搜集工控/燃气/物联网安全新规，解读适配改造要点。", prompt: "搜集工控、燃气监测、物联网安全最新国标 / 行业规范，筛选 2-4 条对产品架构、数据合规有影响的新规，解读适配改造要点。", schedule: "每月 1日 10:00" },
];
