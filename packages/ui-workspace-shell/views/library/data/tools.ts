/** 能力库工具市场静态样例（对齐 work tabs-connectors 内部目录 + 常见外部工具）。 */

export type LibraryTool = {
  id: string;
  name: string;
  description: string;
  group: "internal" | "external";
  mark: string;
  color: string;
};

export const LIBRARY_TOOLS: LibraryTool[] = [
  {
    id: "mw-mail",
    name: "邮件系统",
    description: "读取、发送和整理企业邮件，支持自动归档与待办提醒。",
    group: "internal",
    mark: "邮",
    color: "#3B82F6",
  },
  {
    id: "mw-cloud-doc",
    name: "智慧云文档",
    description: "创建、编辑和协作智慧云文档，支持自然语言管理在线文档内容。",
    group: "internal",
    mark: "云",
    color: "#0EA5E9",
  },
  {
    id: "mw-oa",
    name: "OA系统",
    description: "处理审批、公告和内部流程，支持单点登录与统一认证。",
    group: "internal",
    mark: "OA",
    color: "#6366F1",
  },
  {
    id: "mw-office",
    name: "移动办公",
    description: "管理日程、待办事项和移动端协同任务，随时随地高效办公。",
    group: "internal",
    mark: "办",
    color: "#10B981",
  },
  {
    id: "mw-meeting",
    name: "移动会议",
    description: "创建、查询和管理移动会议，支持快速发起会议和会议纪要生成。",
    group: "internal",
    mark: "会",
    color: "#F59E0B",
  },
  {
    id: "mw-drive",
    name: "移动云盘",
    description: "查看、上传和下载文件，支持生成分享链接，管理移动云端文件。",
    group: "internal",
    mark: "盘",
    color: "#14B8A6",
  },
  {
    id: "github",
    name: "GitHub",
    description: "连接代码仓库，查询 Issue、PR 与仓库信息，辅助研发协作。",
    group: "external",
    mark: "GH",
    color: "#111827",
  },
  {
    id: "slack",
    name: "Slack",
    description: "读写频道消息与通知，把团队沟通接入工作流。",
    group: "external",
    mark: "S",
    color: "#E11D48",
  },
  {
    id: "notion",
    name: "Notion",
    description: "检索与整理 Notion 页面内容，沉淀知识与项目文档。",
    group: "external",
    mark: "N",
    color: "#374151",
  },
  {
    id: "figma",
    name: "Figma",
    description: "读取设计稿结构与标注信息，方便设计与研发对齐。",
    group: "external",
    mark: "F",
    color: "#A855F7",
  },
];
