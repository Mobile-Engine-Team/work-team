/**
 * 数智员工 mock 数据（写死）。
 *
 * Phase 1 先搭页面：数据在此写死，`staff-api.ts` 的 `useStaffMembers()` 直接
 * 返回本数组。后续接入真实后端时，把本文件替换为接口拉取即可，卡片/列表层无需改动。
 *
 * 字段与 legacy robotList.tsx 的 `saas智能体数智员工` 分支对齐：
 * name=agentName, creator=createUserName, status=1/2/3/4,
 * description=agentDesc, updatedAt=updateTime.
 */
import type { StaffMember } from "./staff-types";

/** 头像渐变调色板（品牌色系，inline 作为内容数据）。 */
const GRADIENTS: string[] = [
  "linear-gradient(135deg, #1890ff, #45a6ff)",
  "linear-gradient(135deg, #36cfc9, #1890ff)",
  "linear-gradient(135deg, #722ed1, #45a6ff)",
  "linear-gradient(135deg, #13c2c2, #1890ff)",
  "linear-gradient(135deg, #fa8c16, #1890ff)",
  "linear-gradient(135deg, #52c41a, #45a6ff)",
];

export const MOCK_STAFF: StaffMember[] = [
  {
    "agentId": 769,
    "agentName": "磐小智",
    "agentIcon": "343",
    "updateTime": "+999999999-12-31 23:59:59",
    "agentDesc": "路由",
    "prologue": "您好，我是统一入口小助手，请问有什么可以帮助您？",
    "questions": [
      "今天天气怎么样？"
    ],
    "isDelete": false,
    "businessTypeId": 343,
    "status": 1,
    "top": true,
    "ownerDetail": "张慧02/中移信息技术有限公司/1392****7921",
    "createUserName": "张慧02",
  },
  {
    "agentId": 3186,
    "agentName": "小验智",
    "agentIcon": "2",
    "updateTime": "2026-01-28 14:18:04",
    "agentDesc": "专注于产品功能验收，包括通用弹框能力验收、输出结果文件验收、年龄合规性检查、参数类型检查、补参交互、发送短信通知、上传文件集合业务量等，覆盖各类技能验收，把好产品上线前的 “功能关卡”。",
    "prologue": "大家好，我是小验智！专注于产品功能验收，能精准核验功能是否符合设计标准，从基础操作流畅度到核心功能完整性，每一项都细致把关，帮你把好产品上线前的 “功能关卡”。",
    "questions": [
      "健身房会员情况分析",
      "内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收"
    ],
    "isDelete": false,
    "businessTypeId": 2,
    "status": 4,
    "top": true,
    "ownerDetail": "肖婵婵/中移信息技术有限公司/研发创新中心（平台能力共享中心）/IPA平台创新组厂商/1368****7020",
    "createUserName": "肖婵婵",
  },
  {
    "agentId": 12232,
    "agentName": "科技简报助手om",
    "agentIcon": "343",
    "updateTime": "2026-01-27 17:37:58",
    "agentDesc": "可以给用户推送每日科技日报",
    "prologue": "您好，我能为你推荐AI、通信、手机、具身智能、新能源、无人机、芯片等类科技讯息",
    "questions": [
      "发我科技简报",
      "发我通信简报",
      "发我通信、手机、芯片简报"
    ],
    "isDelete": false,
    "businessTypeId": 343,
    "status": 2,
    "top": true,
    "createUserName": "杨奇民",
  },
  {
    "agentId": 3433,
    "agentName": "多技能协同",
    "agentIcon": "72",
    "updateTime": "2026-01-20 16:58:36",
    "agentDesc": "能够帮助您输出结果文件、输出当前应用路径、输出流程结果",
    "prologue": "您好，我是协同验收智能助手，能够帮助您查看个人的剩余年休假、年休假申请、查看信息公告、开具证明、查看待阅工作等。此外，我还支持发送与接收邮件、发送短信、发送5G消息、Word和Excel文档的读写操作，以及本地文件的管理。随时告诉我，我将竭诚为您服务。",
    "questions": [
      "查看我的剩余年休假并发送短信给13688807020",
      "在D:\\测试中创建文件1.txt，并将查询的年休假信息写入该文件",
      "内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收内置变量验收",
      "查看待阅工作并发送短信给13688807020",
      "通用弹框",
      "参数类型打印"
    ],
    "isDelete": false,
    "businessTypeId": 72,
    "status": 4,
    "top": true,
    "ownerDetail": "肖婵婵/中移信息技术有限公司/研发创新中心（平台能力共享中心）/IPA平台创新组厂商/1368****7020",
    "createUserName": "肖婵婵",
  },
  {
    "agentId": 1742,
    "agentName": "AI旅游助手om",
    "agentIcon": "343",
    "updateTime": "2026-01-20 16:58:13",
    "agentDesc": "旅游规划助手om能根据用户的旅游城市和日期信息，推荐旅游景点等，为用户提供衣食住行闻全方位规划建议",
    "prologue": "您好，我是您的AI旅游规划助手",
    "questions": [
      "我要去重庆玩三天，帮我查询天气景点新闻，给我生成衣食住行全方位的旅游建议，并推送给我",
      "5月1号我要去长沙玩5天，给我旅游规划建议"
    ],
    "isDelete": false,
    "businessTypeId": 343,
    "status": 2,
    "top": true,
    "createUserName": "代玉星",
  },
  {
    "agentId": 590,
    "agentName": "人工介入0903",
    "agentIcon": "1",
    "updateTime": "2026-01-20 16:56:59",
    "agentDesc": "",
    "prologue": "人工介入0903",
    "questions": [
      "人工介入0903",
      "输出文件展示测试0905"
    ],
    "isDelete": false,
    "businessTypeId": 1,
    "status": 4,
    "top": true,
    "ownerDetail": "杨晓锋/中移信息技术有限公司/1368****7455",
    "createUserName": "杨晓锋",
  },
];
