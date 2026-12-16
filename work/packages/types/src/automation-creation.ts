import { z } from "zod";
export const AUTOMATION_PREPARE_TOOL = "mobilework_automation_prepare";
export const AUTOMATION_CREATE_TOOL = "mobilework_automation_create";
export { MAX_AUTOMATION_BATCH } from "./automation-schedule.mjs";
import { MAX_AUTOMATION_BATCH } from "./automation-schedule.mjs";
export const AUTOMATION_QUESTION_HEADER = "自动化任务";
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const automationScheduleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("daily"), time }).strict(),
    z.object({ kind: z.literal("weekly"), time, weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7) }).strict(),
    // 与手动创建「每月」一致：选每月几号（dom），不是选哪几个月。
    z.object({ kind: z.literal("monthly"), time, days: z.array(z.number().int().min(1).max(31)).min(1).max(31) }).strict(),
    z.object({ kind: z.literal("interval"), every: z.number().int().min(1).max(525600), unit: z.enum(["minute", "hour", "day"]) }).strict(),
    z.object({ kind: z.literal("once"), date, time }).strict(),
]);
export const automationDraftSchema = z.object({
    name: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(20000),
    schedule: automationScheduleSchema,
}).strict();
export const automationCreateSchema = z.object({
    requestId: z.string().uuid().describe("prepare 返回的 requestId；重试必须复用，不得自行生成。"),
    tasks: z.array(automationDraftSchema).min(1).max(MAX_AUTOMATION_BATCH),
    explanation: z.string().trim().max(2000).optional(),
}).strict().superRefine((value, ctx) => {
    if (value.tasks.length > 1 && !value.explanation)
        ctx.addIssue({ code: "custom", message: "创建多个任务时必须说明拆分原因。", path: ["explanation"] });
});
export type AutomationDraft = z.infer<typeof automationDraftSchema>;
export const AUTOMATION_CREATION_GUIDE = [
    "【目标】用户要求创建定时/周期任务时，直接创建为已启用的自动化任务；不执行任务内容，不打开表单代替创建。",
    "【边界与上限】name 1–100 字、prompt 1–20000 字；一次最多5条；提交 2 条及以上时 explanation 必填（说明拆分原因）。requestId 只用 prepare 返回的值，重试必须复用，不得自行生成。",
    "【优先用用户已给的信息】先从用户原话提取排期：已明确「每天 8 点」「每周一三五 9 点」「每月 1 号和 15 号」「每 2 小时」「今天 16 点」「单次」等，直接按原话填 schedule，不再提问、不再确认；只有用户没说或说不清的字段才问。",
    `【首轮按场景推荐完整时间】用户没说清楚执行时间时，第一轮用 2–4 个选项给出完整可执行的时间，根据任务语义和场景推荐：例如资讯类给「每天上午 9:00」，周报类给「每周五下午 17:00」，月度账单给「每月 1 号上午 9:00」，临时任务给「今天 12:00 仅执行一次」。每个选项必须同时包含周期和具体时间（HH:mm），不要出现只写「每天」「每周」「每月」而没有时间的半成品选项；同时允许用户手输补充其他频率。`,
    "【二次判断后再补问】用户选中完整选项时直接按其时间创建，不再追问；用户手输的内容不完整（如「按周」「每月」「每两小时」「明天」）时，先解析出类型，再补问缺少的字段：每周 → 星期几（可多选，0=周日，题目设 multiple: true）；每月 → 几号（可多选 1–31，题目设 multiple: true）；固定间隔 → 间隔数值 + 单位（分钟/小时/天）；单次 → 具体日期。类型字段补齐后再问时间，禁止把时间问在星期几/几号之前，也禁止重复询问用户已经给出的字段。question 的题目是一次性静态展示的，不能动态补题，所以需要补问时要重新调用一次 question。",
    `【提问约定】所有 question 题的 header 一律用「${AUTOMATION_QUESTION_HEADER}」；空答案表示跳过（按推荐项处理），取消或停止则不创建；选项一般 2–4 个，允许手输补充。`,
    "【时间基准】用 prepare 返回的 localTime 换算「今天/明天/后天/N 天后」，不要自行猜日期、不要用 UTC。time 用本机时区 24 小时制 HH:mm 且必须补零（如 09:05）；date 用 YYYY-MM-DD。",
    `【参数映射】schedule 只能按以下五种之一填写，字段名和取值必须完全一致：
· 单次：{"kind":"once","date":"2026-11-06","time":"16:00"}
· 每天：{"kind":"daily","time":"08:00"}
· 每周：{"kind":"weekly","time":"09:00","weekdays":[1,3,5]}（0=周日，1=周一 … 6=周六；可多选）
· 每月：{"kind":"monthly","time":"09:00","days":[1,15]}（days 是几号 1–31，可多选；该月没有这一天时不执行）
· 固定间隔：{"kind":"interval","every":2,"unit":"hour"}（unit 只能是 minute/hour/day，every 1–525600）`,
    `【单次硬规则】用户说「单次/只执行一次/仅今天/一次性」时，kind 必须是 once，date 与 time 缺一不可；date 必须是尚未到达的时间点，已过去就停下来用 question 确认「改到明天」或「取消」，不得擅自改成每天。示例：现在 15:03，用户答「单次任务 今天下午16点」→ {"kind":"once","date":"2026-11-06","time":"16:00"}。单次任务只在指定日期当天跑一次，错过不补；名称里不得出现「每天/每日」。`,
    "【间隔边界】对话创建的固定间隔没有「每天几点到几点」窗口，语义是「从创建时刻起每隔 N 时间执行一次」（首次≈创建后 N）。用户要「每天 9:00–18:00 之间每 2 小时」这类窗口时，按每 2 小时的 interval 创建，并在 explanation 说明「对话创建暂不支持每日窗口，可在任务编辑里设置开始/截止时间」，不得声称完全满足。",
    "【一个任务一个时刻】同一任务的多个时间点拆成多条（合并后仍受一次最多5条限制），拆不开就取最接近的支持类型并在 explanation 写清原要求、实际时间和原因。不支持 cron 表达式、秒级间隔、工作日/节假日过滤；遇到这类要求按最接近类型创建并说明差异。",
    "【名称与排期一致】name 必须与 schedule 对应：单次任务不要叫「每日…」，每日任务不要叫「单次…」。提交前自检 kind 与 name 是否矛盾，矛盾就改到一致。",
    "【数量上限】当前最多只能有 5 条启用中的自动化任务（并行生效上限）。如果创建因数量被拒，直接把失败原因告诉用户（例如「并行任务数最多可创建5条」），并提醒用户到定时任务页面关闭或删除不需要的任务；不要再次重试创建，也不要用拆成多次调用的方式绕开。",
    "【创建调用】一次把全部 tasks 放进同一个 mobilework_automation_create 调用，不要拆多次绕过上限；成功后逐条说明执行时间与拆分/近似原因，不重复创建；失败如实说明错误原因（如已达并行任务上限），不得声称已创建或已启用。",
    "【内容与权限】润色 prompt 时保留用户目标、时间口径、约束和输出要求；内容不明确时，问题选项给出 AI新闻及资讯、生成PPT、数据分析、行业分析报告等方向。任务使用来源工作空间的已选模型、默认分配执行位置；不擅自授予完全访问权限；任务依赖应用运行与登录，不能承诺关机执行或未配置的消息推送。",
].join("\n");
export const automationReceiptSchema = z.object({
    jobs: z.array(z.object({
        id: z.string().min(1),
        name: z.string(),
        prompt: z.string(),
        schedule: z.string(),
        enabled: z.boolean(),
        /** 下次执行的本地毫秒时间戳；停用或无法推算时缺省，展示端按「—」处理。 */
        nextRun: z.number().optional(),
    })).min(1).max(MAX_AUTOMATION_BATCH),
    explanation: z.string().optional(),
});
export type AutomationReceipt = z.infer<typeof automationReceiptSchema>;
export const automationSourceCreateSchema = automationCreateSchema.safeExtend({ sourceSessionId: z.string().min(1), sourceDirectory: z.string().min(1) });
