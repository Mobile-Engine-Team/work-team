/** 能力库知识库静态样例（知识中心已下线，仅展示能力库占位数据）。 */

export type LibraryKnowledge = {
  id: string;
  name: string;
  status: "ready" | "update" | "create";
  createdAt: string;
  updatedAt: string;
  storageDir: string;
  desc: string;
};

export const LIBRARY_KNOWLEDGE: LibraryKnowledge[] = [
  {
    id: "kb-product",
    name: "产品知识库",
    status: "ready",
    createdAt: "2026-03-12 10:20",
    updatedAt: "2026-04-02 16:45",
    storageDir: "~/MobileWork/library/产品知识库",
    desc: "产品规格、需求文档与版本说明沉淀。",
  },
  {
    id: "kb-ops",
    name: "运维手册",
    status: "ready",
    createdAt: "2026-02-08 09:10",
    updatedAt: "2026-03-28 11:02",
    storageDir: "~/MobileWork/library/运维手册",
    desc: "发布流程、故障排查与值班手册。",
  },
  {
    id: "kb-legal",
    name: "合规资料",
    status: "update",
    createdAt: "2026-01-20 14:30",
    updatedAt: "2026-04-08 08:18",
    storageDir: "~/MobileWork/library/合规资料",
    desc: "制度、协议与审计材料索引。",
  },
];
