/** 能力库技能市场静态样例（对齐 MobileWork 技能市场卡片字段，非线上接口）。 */

export const SKILL_CATEGORIES = [
  "全部",
  "休闲娱乐",
  "内容创作",
  "办公协作",
  "医疗健康",
  "投资理财",
  "教育学习",
  "数据分析",
  "生活服务",
  "研发运维",
] as const;

export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export type LibrarySkill = {
  id: string;
  name: string;
  description: string;
  category: Exclude<SkillCategory, "全部">;
  mark: string;
  color: string;
  featured?: boolean;
  installs: number;
};

export const LIBRARY_SKILLS: LibrarySkill[] = [
  {
    id: "zh-polish",
    name: "中文写作润色师",
    description: "对中文文稿进行润色，优化表达、文风与用词，提升可读性与专业感。",
    category: "内容创作",
    mark: "中",
    color: "#3B82F6",
    featured: true,
    installs: 1280,
  },
  {
    id: "zalo",
    name: "Zalo助手",
    description: "面向 Zalo Bot 平台的对话与工作流辅助，适合客服与运营场景。",
    category: "研发运维",
    mark: "Z",
    color: "#0EA5E9",
    installs: 420,
  },
  {
    id: "web-dev",
    name: "Web开发专家",
    description: "前端开发答疑与编码指导，覆盖 HTML、CSS、JavaScript 等常见问题。",
    category: "研发运维",
    mark: "W",
    color: "#6366F1",
    featured: true,
    installs: 2100,
  },
  {
    id: "weekly-report",
    name: "周工作综合助手",
    description: "根据工作记录快速生成周报提纲与成稿，梳理进展、风险与下周计划。",
    category: "办公协作",
    mark: "周",
    color: "#10B981",
    installs: 960,
  },
  {
    id: "app-dashboard",
    name: "应用仪表盘",
    description: "设计系统组件与 token 映射说明，帮助快速搭建一致的界面规范。",
    category: "内容创作",
    mark: "仪",
    color: "#F59E0B",
    installs: 310,
  },
  {
    id: "weather",
    name: "天气助手",
    description: "查询实时天气与空气质量，支持出行建议与多城市对比。",
    category: "生活服务",
    mark: "天",
    color: "#38BDF8",
    installs: 1540,
  },
  {
    id: "travel-health",
    name: "旅行健康分析技能",
    description: "出行健康规划、疫苗清单与风险提示，辅助跨境/跨省差旅准备。",
    category: "医疗健康",
    mark: "旅",
    color: "#EF4444",
    installs: 280,
  },
  {
    id: "video-frame",
    name: "视频截帧",
    description: "使用 ffmpeg 从视频中提取关键帧，便于剪辑、封面与内容审核。",
    category: "内容创作",
    mark: "视",
    color: "#A855F7",
    installs: 670,
  },
  {
    id: "tdd",
    name: "测试驱动开发",
    description: "按 TDD 流程编写新功能与重构代码，生成用例与最小实现建议。",
    category: "研发运维",
    mark: "测",
    color: "#14B8A6",
    installs: 890,
  },
  {
    id: "scifi-adventure",
    name: "星之低语科幻冒险",
    description: "文字互动科幻冒险，适合轻松娱乐与创意叙事体验。",
    category: "休闲娱乐",
    mark: "星",
    color: "#8B5CF6",
    featured: true,
    installs: 520,
  },
  {
    id: "wps-work",
    name: "WPS工作助手",
    description: "文档编辑、排版与跨工具协作辅助，提升日常办公效率。",
    category: "办公协作",
    mark: "W",
    color: "#2563EB",
    installs: 3200,
  },
  {
    id: "video-script",
    name: "视频脚本生成器",
    description: "为短视频生成钩子、结构与旁白脚本，覆盖种草、教程等常见类型。",
    category: "内容创作",
    mark: "脚",
    color: "#EC4899",
    installs: 1100,
  },
];
