// session-route 的发送提交主干:sendDraft(续发)与 submitFirstSend(首发)共用的
// 「载荷准备 → 派发」管线。输入侧合规审核由 opencode 插件侧闸门(packages/maf-shield)
// 统一把关,渲染层不做任何发送前预检——包括云端配置是否就绪:那个检查发生在插件送检
// 那一刻(宿主桥 /maf/moderate),失败时插件 throw 一句面向用户的话术,由渲染层换成
// 合规提示气泡(见 maf-refusal-store)。
//
// 唯一例外是「云端模型策略」的会话能力登记(见 domains/model-policy):它不做任何
// 拦截判定,只是让主进程知道本次会话该用哪份云端 allowed_models,失败静默——不是
// 发送前预检。
//
// 这里刻意不含任何专家管理分支:修改专家由模型调用 mobilework_expert_* 工具发起,
// 发送路径不再按文本猜意图、不再覆盖 system prompt、不再禁用工具集
// (见 docs/designs/expert-manager-tool-native.md)。
//
// 形状决策:draftToParts 与 agent 注册校验互相独立，在同一个 Promise.all 中并行。

import type { Client, ComposerDraft, ModelRef } from "@/app/types";
import { captureIdentityGuard } from "@/app/lib/execution-identity";
import {
  hasModelPolicyWorkForSession,
  prepareModelPolicyForSend,
} from "@/react-app/domains/model-policy/model-policy-session";
import { mergeSystemPrompts } from "@/react-app/domains/session/sync/language-system-prompt";
import { withStablePromptIds } from "@/react-app/domains/session/sync/prompt-request-id";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { waitForWorkspaceEngineReload } from "@/react-app/kernel/engine-reload";
import {
  registerSessionRecoveryRun,
  type SessionRecoveryRegistration,
} from "@/react-app/domains/session/status/session-recovery-store";
import { readSkillRegistryOverrides } from "@/react-app/domains/shared/skill-display-names";
import { isSkillInvokeEnabled } from "@/react-app/domains/shared/skill-enablement";
import { buildSendSystemPrompt, draftToParts } from "./session-route-draft";
import { preferEngineSessionError, serializeSDKError } from "./session-route-errors";

type DraftToPartsOptions = NonNullable<Parameters<typeof draftToParts>[2]>;
type DraftPart = Awaited<ReturnType<typeof draftToParts>>["parts"][number];
type SendSystemPromptParams = Parameters<typeof buildSendSystemPrompt>[0];

export type PreparedPromptRequest = {
  /** 带稳定 messageID / part id 的 promptAsync 载荷。 */
  promptRequest: ReturnType<typeof withStablePromptIds<DraftPart>>;
  /** 合并后的 system prompt(空串时 dispatch 不下发 system 参数)。 */
  system: string;
  /** 本轮 recovery 登记;成功 accepted()、失败 failed() 的收口在 dispatchPrompt/调用方。 */
  recoveryRegistration: SessionRecoveryRegistration;
};

/**
 * 发送载荷准备:parts 构建与额外并行前置互相独立,同一个 Promise.all 里并行;
 * 之后依次是 system prompt 构建、稳定 id 赋形、recovery 登记。
 */
export async function preparePromptRequest(params: {
  workspaceId: string;
  sessionId: string;
  draft: ComposerDraft;
  workspaceRoot: string;
  /** 用于按账号 registry 丢掉已禁用技能胶囊。 */
  accountId?: string;
  /** 附件发送策略(buildAttachmentContext 的产物),原样透传 draftToParts。 */
  attachment?: DraftToPartsOptions["attachment"];
  /** 额外的并行前置(续发的 ensurePromptAgentRegistered);其 reject 同样中断本次准备。 */
  extraParallel?: () => Promise<unknown>;
  /** buildSendSystemPrompt 的入参;sessionId 由本函数填。 */
  systemPrompt: Pick<SendSystemPromptParams, "client" | "hostInfo" | "agentForSend" | "prefs" | "selectedKnowledgeBaseIds" | "promptText">;
  /** withStablePromptIds 之前的回调(onSendDraft 的 managerRun 登记)。 */
  beforeRegister?: () => void;
  /** 本轮稳定 message id。 */
  messageId?: string;
  /** 埋点回调(仅续发路径提供;首发路径原本没有这两个 mark)。 */
  perf?: {
    onPartsDone?: (uploadedFileCount: number) => void;
    onSystemReady?: () => void;
  };
}): Promise<PreparedPromptRequest> {
  const assertCurrent = captureIdentityGuard();
  const partsPromise = (params.accountId
    ? readSkillRegistryOverrides(params.accountId).catch(() => ({}))
    : Promise.resolve(null)
  ).then((overrides) => {
    assertCurrent();
    return draftToParts(params.draft, params.workspaceRoot, {
      attachment: params.attachment,
      ...(overrides
        ? { skillInvocable: (skillId: string) => isSkillInvokeEnabled(skillId, overrides) }
        : {}),
    });
  }).then((result) => {
    assertCurrent();
    params.perf?.onPartsDone?.(result.uploadedFileCount);
    return result;
  });
  const extraPromise = params.extraParallel?.() ?? Promise.resolve();
  const [{ parts }] = await Promise.all([
    partsPromise,
    extraPromise,
  ]);
  assertCurrent();
  // system prompt 不再依赖 draftToParts 的产物（附件读取指示已随附件标记进 user parts），
  // 内容只取决于 locale/env/个性化等半静态配置，逐轮恒定以最大化 KV 缓存命中;
  // env 已账号级缓存,代价可忽略。
  const baseSystem = await buildSendSystemPrompt({
    client: params.systemPrompt.client,
    hostInfo: params.systemPrompt.hostInfo,
    sessionId: params.sessionId,
    workspaceRoot: params.workspaceRoot,
    agentForSend: params.systemPrompt.agentForSend,
    prefs: params.systemPrompt.prefs,
    selectedKnowledgeBaseIds: params.systemPrompt.selectedKnowledgeBaseIds,
    promptText: params.systemPrompt.promptText,
  });
  assertCurrent();
  params.perf?.onSystemReady?.();
  const mergedSystem = mergeSystemPrompts(baseSystem);
  params.beforeRegister?.();
  const promptRequest = withStablePromptIds(parts, params.messageId);
  const recoveryRegistration = registerSessionRecoveryRun(
    params.workspaceId,
    params.sessionId,
    promptRequest.messageID,
  );
  return {
    promptRequest,
    system: mergedSystem,
    recoveryRegistration,
  };
}

/**
 * 派发已准备好的 promptAsync 载荷:先等在途 reload → 同步登记 preparing → promptAsync;
 * 成功后 accepted → markRunSubmitted → 置 running。失败时清掉本轮 preparing，避免
 * reload 永久被一轮没有实际提交的请求阻塞。
 */
export async function dispatchPrompt(params: {
  client: Client;
  workspaceId: string;
  sessionId: string;
  prepared: PreparedPromptRequest;
  /** 本会话模型(续发允许 null → 不下发 model 参数;首发必有)。 */
  model: ModelRef | undefined;
  agent: string | null;
  variant: string | null;
  /** 「promptAsync 派发完成」埋点。 */
  mark: (label: string) => void;
  /** 派发失败的专家专属动作(onSendDraft 的 managerRun 置 failed),在 recovery failed() 之后、错误翻译之前调用。 */
  onFailed?: (error: unknown) => void;
  /**
   * 是否为「新建任务」的首发派发。首发时草稿 lead 还没 transfer 到会话，云端模型
   * 策略允许回退草稿 lead；续发只看会话自己的 lead，避免旧会话误命中草稿专家。
   */
  firstSend?: boolean;
}): Promise<void> {
  const assertCurrent = captureIdentityGuard();
  const { promptRequest, system, recoveryRegistration } = params.prepared;
  // 云端模型策略:续发/首发/重试共用的唯一派发点。只有命中会话能力（或需要撤销旧
  // 登记）时才等待主进程处理（登记必须早于 promptAsync——引擎模型请求要按会话能力
  // 取云端 allowed_models）；其余发送同步直通，不给热路径插入额外异步回合。失败
  // 静默，不阻塞发送。放在 reload 等待之前:reload 可能等用户决策，登记应尽早完成。
  const policyOptions = { allowDraftLead: params.firstSend === true };
  if (hasModelPolicyWorkForSession(params.workspaceId, params.sessionId, policyOptions)) {
    await prepareModelPolicyForSend({
      workspaceId: params.workspaceId,
      sessionId: params.sessionId,
      allowDraftLead: params.firstSend === true,
    });
    assertCurrent();
  }
  await waitForWorkspaceEngineReload(params.workspaceId);
  assertCurrent();
  useSessionActivityStore.getState().beginRun(
    params.workspaceId,
    params.sessionId,
    promptRequest.messageID,
  );
  try {
    const result = await params.client.session.promptAsync({
      sessionID: params.sessionId,
      ...promptRequest,
      model: params.model,
      agent: params.agent ?? undefined,
      ...(params.variant ? { variant: params.variant } : {}),
      ...(system ? { system } : {}),
    });
    assertCurrent();
    if (result.error) {
      throw new Error(serializeSDKError(result.error));
    }
    recoveryRegistration.accepted();
    useSessionActivityStore.getState().markRunSubmitted(
      params.workspaceId,
      params.sessionId,
      promptRequest.messageID,
    );
    params.mark("promptAsync 派发完成");
    useSessionActivityStore.getState().setRunStatus(params.workspaceId, params.sessionId, "running");
  } catch (error) {
    assertCurrent();
    recoveryRegistration.failed();
    useSessionActivityStore.getState().completeRun(
      params.workspaceId,
      params.sessionId,
      promptRequest.messageID,
    );
    params.onFailed?.(error);
    throw preferEngineSessionError(error, params.workspaceId, params.sessionId);
  }
}
