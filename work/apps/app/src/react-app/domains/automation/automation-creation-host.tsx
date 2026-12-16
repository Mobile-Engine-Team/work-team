import { automationSourceCreateSchema } from "@openwork/types/automation-creation";
import { resolveAutomationSourceWorkspace } from "./automation-source-workspace";
import { useControlAction } from "../../shell/control/control-provider";
import { useAuth } from "../auth/auth-provider";
import { useOpenworkStore } from "../../kernel/store";
import { readStoredWorkspaceOrDefaultModel } from "../../kernel/model-config";
import { createAutomationBatch, listAutomationJobs, listModels, type AutomationJob } from "../auth/mobilework-client";
import { automationSelectableModelValues } from "./automation-model-availability";
import { automationJobModelValue, readRememberedSessionModel, resolveAutomationChatModel } from "./automation-chat-model";
import { sessionModelKey } from "../../shell/session-route-session-utils";
import { automationDraftSchedule } from "./automation-draft";
import { buildAutomationJobId } from "./automation-job-id";
import { validateAutomationTaskCountLimits } from "./task-count-limits";
import { describeJobSchedule } from "./describe-job-schedule";
import { nextJobRun } from "./job-schedule";
import { t } from "@/i18n";
const receipt = (jobs: AutomationJob[]) => {
    const now = Date.now();
    return jobs.map(job => ({
        id: job.id,
        name: job.name,
        prompt: job.prompt,
        enabled: job.enabled,
        schedule: describeJobSchedule(job),
        nextRun: job.enabled === false ? undefined : nextJobRun(job, now),
    }));
};

export function AutomationCreationHost() {
    const { account, status } = useAuth();
    useControlAction({
        id: "automation.create", label: t("automation.chat.create"), sideEffect: "mutation", bridgeOnly: true, bridgeExecution: "background",
        disabled: status !== "signed-in", requiresArgs: true,
        execute: async (raw) => {
            if (!account)
                throw new Error(t("automation.chat.sign_in"));
            const input = automationSourceCreateSchema.parse(raw);
            const source = input;
            const workspaces = useOpenworkStore.getState().workspaces;
            const workspace = resolveAutomationSourceWorkspace(source.sourceDirectory, workspaces);
            if (!workspace)
                throw new Error(t("automation.chat.workspace_missing"));
            // 会话里选过模型就带回任务；带不回来（或已下架）直接落「自动」，避免任务卡显示「模型已下架」。
            const sourceSessionId = source.sourceSessionId?.trim() ?? "";
            const sessionModel = sourceSessionId
                ? readRememberedSessionModel(account.id, sessionModelKey(workspace.id, sourceSessionId))
                : null;
            const catalogModels = await listModels().catch(() => null);
            const model = resolveAutomationChatModel({
                sessionModel,
                storedModel: readStoredWorkspaceOrDefaultModel(workspace.id),
                selectableValues: catalogModels ? automationSelectableModelValues(catalogModels) : null,
            });
            const modelLabel = model
                ? catalogModels?.find(candidate => `${candidate.id}/${candidate.modelId}` === model)?.name ?? model.split("/").pop() ?? model
                : t("model_select.auto");
            // 主进程 createJobs 要求 model 非空；「自动」用引擎可见的 mw-auto/auto 表示（与弹窗、跑批一致）。
            const jobModel = automationJobModelValue(model);
            const existing = await listAutomationJobs(account.id);
            const fingerprint = JSON.stringify({ tasks: input.tasks, explanation: input.explanation, sourceSessionId: source.sourceSessionId });
            const prior = existing.filter(job => job.creationRequestId === input.requestId);
            if (prior.length) {
                if (prior.some(job => job.creationFingerprint !== fingerprint))
                    throw new Error(t("automation.chat.request_used"));
                return { jobs: receipt(prior), explanation: input.explanation };
            }
            const now = Date.now();
            const ids = new Set(existing.map(job => job.id));
            const drafts: AutomationJob[] = input.tasks.map(draft => {
                const id = buildAutomationJobId(ids);
                ids.add(id);
                return { id, name: draft.name, prompt: draft.prompt, model: jobModel, modelLabel, mode: "craft", enabled: true, useDefaultWorkspace: true, createdAt: now, ...automationDraftSchedule(draft, now) };
            });
            const checked = [...existing];
            for (const draft of drafts) {
                const violation = validateAutomationTaskCountLimits(checked, draft, now);
                if (violation)
                    throw new Error(t(violation.kind === "active-count" ? "automation.modal.limit_active_count" : "automation.modal.limit_timepoint_count", { limit: violation.limit }));
                checked.push(draft);
            }
            const jobs = await createAutomationBatch(account.id, { requestId: input.requestId, fingerprint, expectedJobs: existing, drafts });
            window.dispatchEvent(new Event("automation-run-done"));
            return { jobs: receipt(jobs), explanation: input.explanation };
        },
    });
    return null;
}
