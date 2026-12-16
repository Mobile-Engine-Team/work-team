import { randomUUID } from "node:crypto";
import { AUTOMATION_CREATION_GUIDE, automationCreateSchema } from "@openwork/types/automation-creation";
import { uiBridgeRequest } from "./ui-control-bridge.js";
type Context = {
    sessionID?: string;
    directory?: string;
    worktree?: string;
};
export function automationTools(request = uiBridgeRequest) {
    return {
        mobilework_automation_prepare: {
            description: "用户希望创建定时或周期自动化任务时先调用，获取创建规则、支持的时间配置和当前时间。只准备，不创建任务。",
            args: {},
            async execute() {
                return JSON.stringify({ requestId: randomUUID(), localTime: new Date().toString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, instructions: AUTOMATION_CREATION_GUIDE });
            },
        },
        mobilework_automation_create: {
            description: "按 prepare 规则完成追问后，直接创建并启用1–5条自动化任务。只在用户要求创建时调用；重试复用 requestId。成功返回真实任务，无需用户提交表单。",
            args: automationCreateSchema.shape,
            async execute(input: unknown, context: Context) {
                const parsed = automationCreateSchema.safeParse(input);
                if (!parsed.success)
                    return JSON.stringify({ ok: false, error: parsed.error.message });
                if (!context.sessionID || !(context.directory || context.worktree))
                    return JSON.stringify({ ok: false, error: "缺少来源会话信息，无法创建自动化任务。" });
                return JSON.stringify(await request("/execute", {
                    method: "POST",
                    timeoutMs: 30000,
                    body: { actionId: "automation.create", args: { ...parsed.data, sourceSessionId: context.sessionID, sourceDirectory: context.directory || context.worktree } },
                }));
            },
        },
    };
}
