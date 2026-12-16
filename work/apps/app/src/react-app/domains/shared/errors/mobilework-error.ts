import { EXECUTION_IDENTITY_ERROR } from "@openwork/types/execution-identity";
import { PROMPT_ENHANCEMENT_ERRORS } from "@openwork/types/prompt-enhancement";
import { t } from "@/i18n";
import {
  classifyMobileWorkHttpStatus,
  isMobileWorkErrorCode,
  MOBILEWORK_HTTP_ERROR_DEFINITIONS,
} from "@openwork/types/errors";
import { MOBILEWORK_IPC_ERROR_DEFINITIONS } from "@openwork/types/ipc-errors";
import { MOBILEWORK_RUNTIME_ERROR_DEFINITIONS } from "@openwork/types/runtime-errors";
import { MOBILEWORK_MODEL_ERROR_DEFINITIONS } from "@openwork/types/model-errors";
import {
  extensionErrorIdFromCauseCode,
  isMobileWorkExtensionErrorId,
  MOBILEWORK_EXTENSION_ERROR_DEFINITIONS,
  type MobileWorkExtensionErrorId,
} from "@openwork/types/extension-errors";
import {
  connectorErrorIdFromCauseCode,
  connectorErrorIdFromCode,
  isMobileWorkConnectorErrorId,
  MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS,
  type MobileWorkConnectorErrorId,
} from "@openwork/types/connector-errors";
import { redactMobileWorkDiagnosticText } from "@openwork/types/error-diagnostics";
import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "@openwork/types/errors";

type MobileWorkErrorDefinition = {
  code: string;
  titleKey: string;
  descriptionKey: string;
  /**
   * 重试属性与恢复动作。形状与 `@openwork/types/errors`、`model-errors.mjs` 的
   * 既有定义一致；此处可选，只有「展示面需要给出口按钮」的错误才登记。
   *
   * 注意：`retryable` 只描述这个失败在语义上是否值得再试一次，**不驱动任何自动
   * 重试**（development-guidelines §2.5 / §2.6）。它的唯一消费方是展示层——决定
   * `action` 给哪种按钮、文案怎么措辞。
   */
  retryable?: MobileWorkErrorRetryability;
  action?: MobileWorkErrorAction;
};

const MOBILEWORK_ERROR_DEFINITIONS = {
  promptEnhancementInvalidInput: {
    code: PROMPT_ENHANCEMENT_ERRORS.invalid_input.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.invalid_input.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.invalid_input.action,
    titleKey: "errors.prompt_enhancement.invalid_input.title",
    descriptionKey: "errors.prompt_enhancement.invalid_input.description",
  },
  promptEnhancementTooLong: {
    code: PROMPT_ENHANCEMENT_ERRORS.input_too_long.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.input_too_long.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.input_too_long.action,
    titleKey: "errors.prompt_enhancement.input_too_long.title",
    descriptionKey: "errors.prompt_enhancement.input_too_long.description",
  },
  promptEnhancementModelUnavailable: {
    code: PROMPT_ENHANCEMENT_ERRORS.model_unavailable.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.model_unavailable.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.model_unavailable.action,
    titleKey: "errors.prompt_enhancement.model_unavailable.title",
    descriptionKey: "errors.prompt_enhancement.model_unavailable.description",
  },
  promptEnhancementAuthRequired: {
    code: PROMPT_ENHANCEMENT_ERRORS.authentication_required.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.authentication_required.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.authentication_required.action,
    titleKey: "errors.prompt_enhancement.authentication_required.title",
    descriptionKey: "errors.prompt_enhancement.authentication_required.description",
  },
  promptEnhancementQuotaExceeded: {
    code: PROMPT_ENHANCEMENT_ERRORS.quota_exceeded.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.quota_exceeded.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.quota_exceeded.action,
    titleKey: "errors.prompt_enhancement.quota_exceeded.title",
    descriptionKey: "errors.prompt_enhancement.quota_exceeded.description",
  },
  promptEnhancementTimeout: {
    code: PROMPT_ENHANCEMENT_ERRORS.timeout.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.timeout.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.timeout.action,
    titleKey: "errors.prompt_enhancement.timeout.title",
    descriptionKey: "errors.prompt_enhancement.timeout.description",
  },
  promptEnhancementFailed: {
    code: PROMPT_ENHANCEMENT_ERRORS.model_error.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.model_error.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.model_error.action,
    titleKey: "errors.prompt_enhancement.model_error.title",
    descriptionKey: "errors.prompt_enhancement.model_error.description",
  },
  promptEnhancementInvalidOutput: {
    code: PROMPT_ENHANCEMENT_ERRORS.invalid_output.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.invalid_output.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.invalid_output.action,
    titleKey: "errors.prompt_enhancement.invalid_output.title",
    descriptionKey: "errors.prompt_enhancement.invalid_output.description",
  },
  promptEnhancementPolicyBlocked: {
    code: PROMPT_ENHANCEMENT_ERRORS.policy_blocked.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.policy_blocked.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.policy_blocked.action,
    titleKey: "errors.prompt_enhancement.policy_blocked.title",
    descriptionKey: "errors.prompt_enhancement.policy_blocked.description",
  },
  promptEnhancementDuplicate: {
    code: PROMPT_ENHANCEMENT_ERRORS.duplicate_request.code,
    retryable: PROMPT_ENHANCEMENT_ERRORS.duplicate_request.retryable,
    action: PROMPT_ENHANCEMENT_ERRORS.duplicate_request.action,
    titleKey: "errors.prompt_enhancement.duplicate_request.title",
    descriptionKey: "errors.prompt_enhancement.duplicate_request.description",
  },

  authLoginNetwork: {
    code: "MW101050020",
    titleKey: "errors.auth.failed.login_network.title",
    descriptionKey: "login.network_error",
  },
  authOidcLogin: {
    code: "MW101050044",
    titleKey: "errors.auth.failed.sign_in_oidc.title",
    descriptionKey: "errors.auth.failed.sign_in_oidc.description",
  },
  // 登录态密钥（vault-key-sm4）由系统钥匙串包裹，钥匙串被锁时读不出密钥 → 主进程
  // 拒绝保存登录态并带上 vaultReason=keychain-locked（见 oidc.mjs OIDC_ERROR_ID）。
  // 与「环境不支持安全保存登录态」不同，这条是用户可自解的：解锁钥匙串后重新登录。
  // retryable 只描述「值得再试」并驱动展示层措辞，不触发任何自动重试
  // （development-guidelines §2.5/§2.6）；重试出口就是登录页那个登录按钮。
  authVaultKeychainLocked: {
    code: "MW101050059",
    titleKey: "errors.auth.failed.vault_keychain_locked.title",
    descriptionKey: "errors.auth.failed.vault_keychain_locked.description",
    retryable: true,
    action: "RETRY",
  },
  // Linux 没有可用系统钥匙串（桌面环境未识别 / basic_text）时不再退化成明文
  // 保存：主进程拒绝保存登录态并带上 vaultReason=no-keychain。装好或切换钥匙串
  // 后重新登录即可，与「钥匙串被锁」同理，只是解法不同。
  authVaultNoKeychain: {
    code: "MW101050061",
    titleKey: "errors.auth.failed.vault_no_keychain.title",
    descriptionKey: "errors.auth.failed.vault_no_keychain.description",
    retryable: true,
    action: "RETRY",
  },
  authSecureStorageUnavailable: {
    code: "MW101050063",
    titleKey: "errors.auth.failed.secure_storage.title",
    descriptionKey: "errors.auth.failed.secure_storage.description",
    retryable: true,
    action: "RETRY",
  },
  authOidcConfigMissing: {
    code: "MW201011003",
    titleKey: "errors.auth.missing.oidc_config.title",
    descriptionKey: "errors.auth.missing.oidc_config.description",
  },
  authOidcCallbackUnavailable: {
    code: "MW101030001",
    titleKey: "errors.auth.unavailable.oidc_callback.title",
    descriptionKey: "errors.auth.unavailable.oidc_callback.description",
  },
  authOidcCallbackInvalid: {
    code: "MW201010006",
    titleKey: "errors.auth.invalid.oidc_callback.title",
    descriptionKey: "errors.auth.invalid.oidc_callback.description",
  },
  authOidcAuthorizationCodeMissing: {
    code: "MW201011001",
    titleKey: "errors.auth.missing.oidc_authorization_code.title",
    descriptionKey: "errors.auth.missing.oidc_authorization_code.description",
  },
  authOidcStateMissing: {
    code: "MW201011008",
    titleKey: "errors.auth.missing.oidc_state.title",
    descriptionKey: "errors.auth.missing.oidc_state.description",
  },
  authOidcStateInvalid: {
    code: "MW201010008",
    titleKey: "errors.auth.invalid.oidc_state.title",
    descriptionKey: "errors.auth.invalid.oidc_state.description",
  },
  authOidcIdpRejected: {
    code: "MW101050014",
    titleKey: "errors.auth.failed.oidc_idp_rejected.title",
    descriptionKey: "errors.auth.failed.oidc_idp_rejected.description",
  },
  authOidcTokenExchange: {
    code: "MW101050021",
    titleKey: "errors.auth.failed.oidc_token_exchange.title",
    descriptionKey: "errors.auth.failed.oidc_token_exchange.description",
  },
  authOidcNetwork: {
    code: "MW101050022",
    titleKey: "errors.auth.failed.oidc_network.title",
    descriptionKey: "errors.auth.failed.oidc_network.description",
  },
  authOidcUserInfo: {
    code: "MW101050023",
    titleKey: "errors.auth.failed.oidc_userinfo.title",
    descriptionKey: "errors.auth.failed.oidc_userinfo.description",
  },
  authOidcAccessTokenMissing: {
    code: "MW201011009",
    titleKey: "errors.auth.missing.oidc_access_token.title",
    descriptionKey: "errors.auth.missing.oidc_access_token.description",
  },
  authOidcTimeout: {
    code: "MW101032034",
    titleKey: "errors.auth.timeout.oidc_login.title",
    descriptionKey: "errors.auth.timeout.oidc_login.description",
  },
  authSimTimeout: {
    code: "MW101032035",
    titleKey: "errors.auth.timeout.sim_login.title",
    descriptionKey: "errors.auth.timeout.sim_login.description",
  },
  authOidcBrowserOpen: {
    code: "MW101050055",
    titleKey: "errors.auth.failed.oidc_browser_open.title",
    descriptionKey: "errors.auth.failed.oidc_browser_open.description",
  },
  authOidcCallbackStart: {
    code: "MW101050056",
    titleKey: "errors.auth.failed.oidc_callback_start.title",
    descriptionKey: "errors.auth.failed.oidc_callback_start.description",
  },
  authOidcDesktopRequired: {
    code: "MW101030015",
    titleKey: "errors.auth.unavailable.oidc_desktop_required.title",
    descriptionKey: "errors.auth.unavailable.oidc_desktop_required.description",
  },
  authPackageBlocked: {
    code: "MW101050060",
    titleKey: "errors.auth.failed.package_blocked.title",
    descriptionKey: "errors.auth.failed.package_blocked.description",
  },
  // 版本校验服务拿不到明确结论（接口地址未配置、502/503、超时、网络错误、
  // 响应结构异常、业务 code ≠ 0）。与 authPackageBlocked 区分：那条是「版本
  // 确认不在列表」，这条是「压根没校验成功」，用户该做的是稍后重试。
  authPackageCheckUnavailable: {
    code: "MW101050062",
    titleKey: "errors.auth.failed.package_check_unavailable.title",
    descriptionKey: "errors.auth.failed.package_check_unavailable.description",
    retryable: true,
    action: "RETRY",
  },
  cloudPortalMissing: {
    code: "MW207511001",
    titleKey: "errors.cloud.missing.portal.title",
    descriptionKey: "errors.cloud.missing.portal.description",
  },
  httpInvalidRequest: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpInvalidRequest.code,
    titleKey: "errors.http.invalid_request.title",
    descriptionKey: "errors.http.invalid_request.description",
  },
  httpUnauthenticated: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpUnauthenticated.code,
    titleKey: "errors.http.unauthenticated.title",
    descriptionKey: "errors.http.unauthenticated.description",
  },
  httpDenied: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpDenied.code,
    titleKey: "errors.http.denied.title",
    descriptionKey: "errors.http.denied.description",
  },
  httpNotFound: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpNotFound.code,
    titleKey: "errors.http.not_found.title",
    descriptionKey: "errors.http.not_found.description",
  },
  httpConflict: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpConflict.code,
    titleKey: "errors.http.conflict.title",
    descriptionKey: "errors.http.conflict.description",
  },
  httpTimeout: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpTimeout.code,
    titleKey: "errors.http.timeout.title",
    descriptionKey: "errors.http.timeout.description",
  },
  httpUnavailable: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpUnavailable.code,
    titleKey: "errors.http.unavailable.title",
    descriptionKey: "errors.http.unavailable.description",
  },
  httpRequestFailed: {
    code: MOBILEWORK_HTTP_ERROR_DEFINITIONS.httpRequestFailed.code,
    titleKey: "errors.http.failed.title",
    descriptionKey: "errors.http.failed.description",
  },
  ipcDesktopUnavailable: {
    code: MOBILEWORK_IPC_ERROR_DEFINITIONS.ipcDesktopUnavailable.code,
    titleKey: "errors.runtime.unavailable.desktop_bridge.title",
    descriptionKey: "errors.runtime.unavailable.desktop_bridge.description",
  },
  ipcDesktopFailed: {
    code: MOBILEWORK_IPC_ERROR_DEFINITIONS.ipcDesktopFailed.code,
    titleKey: "errors.runtime.unknown.desktop_operation.title",
    descriptionKey: "errors.runtime.unknown.desktop_operation.description",
  },
  engineWorkspaceUnreachable: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineWorkspaceUnreachable.code,
    titleKey: "errors.runtime.unavailable.engine_workspace.title",
    descriptionKey: "errors.runtime.unavailable.engine_workspace.description",
  },
  engineProcessExited: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineProcessExited.code,
    titleKey: "errors.runtime.failed.engine_process_exited.title",
    descriptionKey: "errors.runtime.failed.engine_process_exited.description",
  },
  engineStartTerminated: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineStartTerminated.code,
    titleKey: "errors.runtime.failed.engine_start_terminated.title",
    descriptionKey: "errors.runtime.failed.engine_start_terminated.description",
  },
  engineStartTimeout: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineStartTimeout.code,
    titleKey: "errors.runtime.failed.engine_start_timeout.title",
    descriptionKey: "errors.runtime.failed.engine_start_timeout.description",
  },
  enginePermissionDenied: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.enginePermissionDenied.code,
    titleKey: "errors.runtime.failed.engine_permission_denied.title",
    descriptionKey: "errors.runtime.failed.engine_permission_denied.description",
  },
  engineOutOfMemory: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineOutOfMemory.code,
    titleKey: "errors.runtime.failed.engine_out_of_memory.title",
    descriptionKey: "errors.runtime.failed.engine_out_of_memory.description",
  },
  executionIdentityStale: {
    ...EXECUTION_IDENTITY_ERROR,
    titleKey: "errors.auth.conflict.execution_identity.title",
    descriptionKey: "errors.auth.conflict.execution_identity.description",
  },
  runtimeRecovering: {
    ...MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.runtimeRecovering,
    titleKey: "errors.runtime.unavailable.recovering.title",
    descriptionKey: "errors.runtime.unavailable.recovering.description",
  },
  runtimeRestartRequired: {
    ...MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.runtimeRestartRequired,
    titleKey: "errors.runtime.conflict.restart_required.title",
    descriptionKey: "errors.runtime.conflict.restart_required.description",
  },
  engineStartFailed: {
    code: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineStartFailed.code,
    titleKey: "errors.runtime.failed.engine_start.title",
    descriptionKey: "errors.runtime.failed.engine_start.description",
  },
  skillAlreadyExists: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.skillAlreadyExists.code,
    titleKey: "errors.extension.conflict.skill_already_exists.title",
    descriptionKey: "errors.extension.conflict.skill_already_exists.description",
  },
  skillLocked: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.skillLocked.code,
    titleKey: "errors.extension.conflict.skill_locked.title",
    descriptionKey: "errors.extension.conflict.skill_locked.description",
  },
  skillInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.skillInvalid.code,
    titleKey: "errors.extension.invalid.skill.title",
    descriptionKey: "errors.extension.invalid.skill.description",
  },
  skillArchiveInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.skillArchiveInvalid.code,
    titleKey: "errors.file.invalid.skill_archive.title",
    descriptionKey: "errors.file.invalid.skill_archive.description",
  },
  extensionIoFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.extensionIoFailed.code,
    titleKey: "errors.extension.failed.io.title",
    descriptionKey: "errors.extension.failed.io.description",
  },
  expertSlugInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertSlugInvalid.code,
    titleKey: "errors.extension.invalid.expert_slug.title",
    descriptionKey: "errors.extension.invalid.expert_slug.description",
  },
  expertPackageKindInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertPackageKindInvalid.code,
    titleKey: "errors.extension.invalid.expert_package_kind.title",
    descriptionKey: "errors.extension.invalid.expert_package_kind.description",
  },
  expertPackagePathInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertPackagePathInvalid.code,
    titleKey: "errors.file.invalid.expert_package_path.title",
    descriptionKey: "errors.file.invalid.expert_package_path.description",
  },
  expertRevisionRequired: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertRevisionRequired.code,
    titleKey: "errors.extension.missing.expert_revision.title",
    descriptionKey: "errors.extension.missing.expert_revision.description",
  },
  expertNotFound: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertNotFound.code,
    titleKey: "errors.extension.not_found.expert.title",
    descriptionKey: "errors.extension.not_found.expert.description",
  },
  expertPackageTypeConflict: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertPackageTypeConflict.code,
    titleKey: "errors.extension.conflict.expert_package_type.title",
    descriptionKey: "errors.extension.conflict.expert_package_type.description",
  },
  expertRevisionConflict: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertRevisionConflict.code,
    titleKey: "errors.extension.conflict.expert_revision.title",
    descriptionKey: "errors.extension.conflict.expert_revision.description",
  },
  expertDeleteFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertDeleteFailed.code,
    titleKey: "errors.extension.failed.expert_delete.title",
    descriptionKey: "errors.extension.failed.expert_delete.description",
  },
  expertRecoveryFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertRecoveryFailed.code,
    titleKey: "errors.extension.partial.expert_recovery.title",
    descriptionKey: "errors.extension.partial.expert_recovery.description",
  },
  expertRunning: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertRunning.code,
    titleKey: "errors.extension.failed.expert_running.title",
    descriptionKey: "errors.extension.failed.expert_running.description",
  },
  expertDeleteInProgress: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertDeleteInProgress.code,
    titleKey: "errors.extension.failed.expert_delete_progress.title",
    descriptionKey: "errors.extension.failed.expert_delete_progress.description",
  },
  expertManagerDesktopRequired: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerDesktopRequired.code,
    titleKey: "errors.extension.missing.expert_manager_desktop.title",
    descriptionKey: "errors.extension.missing.expert_manager_desktop.description",
  },
  expertManagerPackageMissing: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerPackageMissing.code,
    titleKey: "errors.extension.missing.expert_manager_package.title",
    descriptionKey: "errors.extension.missing.expert_manager_package.description",
  },
  expertManagerInstallCancelled: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerInstallCancelled.code,
    titleKey: "errors.extension.cancelled.expert_manager_install.title",
    descriptionKey: "errors.extension.cancelled.expert_manager_install.description",
  },
  expertManagerRuntimeDisabled: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerRuntimeDisabled.code,
    titleKey: "errors.runtime.failed.expert_manager_disabled.title",
    descriptionKey: "errors.runtime.failed.expert_manager_disabled.description",
  },
  expertManagerCopyFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerCopyFailed.code,
    titleKey: "errors.extension.failed.expert_manager_copy.title",
    descriptionKey: "errors.extension.failed.expert_manager_copy.description",
  },
  expertManagerPreflightFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerPreflightFailed.code,
    titleKey: "errors.runtime.failed.expert_manager_preflight.title",
    descriptionKey: "errors.runtime.failed.expert_manager_preflight.description",
  },
  expertManagerSwapFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerSwapFailed.code,
    titleKey: "errors.extension.failed.expert_manager_swap.title",
    descriptionKey: "errors.extension.failed.expert_manager_swap.description",
  },
  expertManagerRegistryFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerRegistryFailed.code,
    titleKey: "errors.extension.failed.expert_manager_registry.title",
    descriptionKey: "errors.extension.failed.expert_manager_registry.description",
  },
  expertProposalBusy: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalBusy.code,
    titleKey: "errors.extension.conflict.expert_proposal_busy.title",
    descriptionKey: "errors.extension.conflict.expert_proposal_busy.description",
  },
  expertProposalExpired: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalExpired.code,
    titleKey: "errors.extension.failed.expert_proposal_expired.title",
    descriptionKey: "errors.extension.failed.expert_proposal_expired.description",
  },
  expertProposalInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalInvalid.code,
    titleKey: "errors.extension.invalid.expert_proposal.title",
    descriptionKey: "errors.extension.invalid.expert_proposal.description",
  },
  expertProposalBlocked: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalBlocked.code,
    titleKey: "errors.extension.blocked.expert_proposal.title",
    descriptionKey: "errors.extension.blocked.expert_proposal.description",
  },
  expertProposalTooLarge: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalTooLarge.code,
    titleKey: "errors.extension.blocked.expert_proposal_too_large.title",
    descriptionKey: "errors.extension.blocked.expert_proposal_too_large.description",
  },
  expertProposalConflict: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertProposalConflict.code,
    titleKey: "errors.extension.conflict.expert_proposal.title",
    descriptionKey: "errors.extension.conflict.expert_proposal.description",
  },
  expertManagerUnavailable: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerUnavailable.code,
    titleKey: "errors.runtime.unavailable.expert_manager.title",
    descriptionKey: "errors.runtime.unavailable.expert_manager.description",
  },
  expertManagerFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertManagerFailed.code,
    titleKey: "errors.extension.failed.expert_manager.title",
    descriptionKey: "errors.extension.failed.expert_manager.description",
  },
  expertSyncFailed: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertSyncFailed.code,
    titleKey: "errors.extension.failed.expert_sync.title",
    descriptionKey: "errors.extension.failed.expert_sync.description",
  },
  expertWorkspaceInvalid: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertWorkspaceInvalid.code,
    titleKey: "errors.extension.blocked.expert_workspace.title",
    descriptionKey: "errors.extension.blocked.expert_workspace.description",
  },
  expertAgentMismatch: {
    code: MOBILEWORK_EXTENSION_ERROR_DEFINITIONS.expertAgentMismatch.code,
    titleKey: "errors.extension.failed.expert_agent_mismatch.title",
    descriptionKey: "errors.extension.failed.expert_agent_mismatch.description",
  },
  modelAutoRequestInvalid: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
    titleKey: "errors.model.invalid.auto_request.title",
    descriptionKey: "errors.model.invalid.auto_request.description",
  },
  modelAutoTargetMissing: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoTargetMissing.code,
    titleKey: "errors.model.missing.auto_target.title",
    descriptionKey: "errors.model.missing.auto_target.description",
  },
  modelConfigReadbackFailed: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigReadbackFailed.code,
    titleKey: "errors.model.failed.model_config.title",
    descriptionKey: "errors.model.failed.model_config.description",
  },
  modelConfigWriteFailed: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigWriteFailed.code,
    titleKey: "errors.model.failed.model_config_write.title",
    descriptionKey: "errors.model.failed.model_config_write.description",
  },
  modelConfigRollbackFailed: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelConfigRollbackFailed.code,
    titleKey: "errors.model.failed.model_config_rollback.title",
    descriptionKey: "errors.model.failed.model_config_rollback.description",
  },
  modelProviderMigrationFailed: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderMigrationFailed.code,
    titleKey: "errors.model.failed.provider_id_migration.title",
    descriptionKey: "errors.model.failed.provider_id_migration.description",
  },
  modelUnavailable: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelUnavailable.code,
    titleKey: "errors.model.unavailable.app_model_not_available.title",
    descriptionKey: "errors.model.unavailable.app_model_not_available.description",
  },
  // Moma 对照表里「模型资源不存在」的三种细分场景：标题相同，说明与动作不同。
  modelGrayUnreleased: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelGrayUnreleased.code,
    titleKey: "errors.model.unavailable.app_model_not_available.title",
    descriptionKey: "errors.model.unavailable.gray.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelGrayUnreleased.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelGrayUnreleased.action,
  },
  modelPresetUnavailable: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelPresetUnavailable.code,
    titleKey: "errors.model.unavailable.app_model_not_available.title",
    descriptionKey: "errors.model.unavailable.preset.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelPresetUnavailable.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelPresetUnavailable.action,
  },
  modelResourceMissing: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResourceMissing.code,
    titleKey: "errors.model.unavailable.app_model_not_available.title",
    descriptionKey: "errors.model.unavailable.resource_missing.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResourceMissing.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResourceMissing.action,
  },
  composerModelUnavailable: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.composerModelUnavailable.code,
    titleKey: "errors.model.unavailable.composer_model_unavailable.title",
    descriptionKey: "errors.model.unavailable.composer_model_unavailable.description",
  },
  sessionFailed: {
    code: "MW103050001",
    titleKey: "app.error_session_failed",
    descriptionKey: "errors.session.failed.app_session.description",
  },
  sessionStopFailed: {
    code: "MW103050074",
    titleKey: "errors.session.failed.stop_run.title",
    descriptionKey: "errors.session.failed.stop_run.description",
  },
  sessionRetryExhausted: {
    code: "MW103050002",
    titleKey: "errors.session.retry.exhausted.title",
    descriptionKey: "errors.session.retry.exhausted.description",
  },
  sessionRetryInProgress: {
    code: "MW103050003",
    titleKey: "errors.session.retry.in_progress.title",
    descriptionKey: "errors.session.retry.in_progress.description",
  },
  sessionRetryNetworkOk: {
    code: "MW103050004",
    titleKey: "errors.session.retry.network_ok.title",
    descriptionKey: "errors.session.retry.network_ok.description",
  },
  sessionRetryNetworkOfficeDown: {
    code: "MW103050005",
    titleKey: "errors.session.retry.network_office_down.title",
    descriptionKey: "errors.session.retry.network_office_down.description",
  },
  sessionRetryNetworkInternetDown: {
    code: "MW103050006",
    titleKey: "errors.session.retry.network_internet_down.title",
    descriptionKey: "errors.session.retry.network_internet_down.description",
  },
  sessionRetryNetworkBothDown: {
    code: "MW103050007",
    titleKey: "errors.session.retry.network_both_down.title",
    descriptionKey: "errors.session.retry.network_both_down.description",
  },
  sessionRetryNetworkGate: {
    code: "MW103050008",
    titleKey: "errors.session.retry.network_gate.title",
    descriptionKey: "errors.session.retry.network_gate.description",
  },
  // Provider 401/403 的四档。上游网关把凭据失效、票据过期、配额耗尽都回成 401，
  // 统一说「请检查凭据」会把用户支去查一个没坏的东西——2026-08-12 的现场就是跑了
  // 6 分钟后瞬时 401，凭据始终有效，用户重发一次即通过。按可恢复性分档，让用户
  // 拿着具体错误码自己决策；识别不出措辞时落 providerAuth 兜底，行为不劣化。
  providerAuthCredentialInvalid: {
    code: "MW101050007",
    titleKey: "errors.auth.failed.provider_credential_invalid.title",
    descriptionKey: "errors.auth.failed.provider_credential_invalid.description",
    retryable: false,
    action: "REAUTHENTICATE",
  },
  providerAuthCredentialExpired: {
    code: "MW101050008",
    titleKey: "errors.auth.failed.provider_credential_expired.title",
    descriptionKey: "errors.auth.failed.provider_credential_expired.description",
    retryable: true,
    action: "RETRY",
  },
  providerAuthQuotaExhausted: {
    code: "MW101050009",
    titleKey: "errors.auth.failed.provider_quota_exhausted.title",
    descriptionKey: "errors.auth.failed.provider_quota_exhausted.description",
    retryable: true,
    action: "RETRY_LATER",
  },
  providerAuth: {
    code: "MW101050006",
    titleKey: "app.error_provider_auth_failed",
    descriptionKey: "errors.auth.failed.app_provider_auth.description",
    retryable: "conditional",
    action: "RECOVER_OR_SUPPORT",
  },
  rateLimit: {
    code: "MW100033001",
    titleKey: "app.error_rate_limit",
    descriptionKey: "errors.common.rate_limited.app_rate_limit.description",
  },
  contextOverflow: {
    code: "MW204015001",
    titleKey: "errors.model.blocked.app_context_overflow.title",
    descriptionKey: "app.error_context_overflow",
  },
  compactionFailed: {
    code: "MW204015003",
    titleKey: "errors.model.failed.app_compaction_failed.title",
    descriptionKey: "app.error_compaction_failed",
  },
  mcpNameInvalid: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpNameInvalid.code,
    titleKey: "errors.connector.invalid.mcp_name.title",
    descriptionKey: "errors.connector.invalid.mcp_name.description",
  },
  mcpConfigInvalid: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpConfigInvalid.code,
    titleKey: "errors.connector.invalid.mcp_config.title",
    descriptionKey: "errors.connector.invalid.mcp_config.description",
  },
  emailNotConfigured: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.emailNotConfigured.code,
    titleKey: "errors.connector.missing.email_config.title",
    descriptionKey: "errors.connector.missing.email_config.description",
  },
  mcpConfigMissing: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpConfigMissing.code,
    titleKey: "errors.connector.missing.mcp_config.title",
    descriptionKey: "errors.connector.missing.mcp_config.description",
  },
  mcpServiceNotFound: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpServiceNotFound.code,
    titleKey: "errors.connector.not_found.mcp_service.title",
    descriptionKey: "errors.connector.not_found.mcp_service.description",
  },
  slackIdentityNotFound: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.slackIdentityNotFound.code,
    titleKey: "errors.connector.not_found.slack_identity.title",
    descriptionKey: "errors.connector.not_found.slack_identity.description",
  },
  telegramIdentityNotFound: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.telegramIdentityNotFound.code,
    titleKey: "errors.connector.not_found.telegram_identity.title",
    descriptionKey: "errors.connector.not_found.telegram_identity.description",
  },
  connectorDesktopRequired: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorDesktopRequired.code,
    titleKey: "errors.connector.unavailable.desktop.title",
    descriptionKey: "errors.connector.unavailable.desktop.description",
  },
  identityServiceUnavailable: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.identityServiceUnavailable.code,
    titleKey: "errors.connector.unavailable.identity_service.title",
    descriptionKey: "errors.connector.unavailable.identity_service.description",
  },
  mediaStoreUnavailable: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mediaStoreUnavailable.code,
    titleKey: "errors.connector.unavailable.media_store.title",
    descriptionKey: "errors.connector.unavailable.media_store.description",
  },
  connectorConfigReadOnly: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorConfigReadOnly.code,
    titleKey: "errors.connector.unavailable.config_read_only.title",
    descriptionKey: "errors.connector.unavailable.config_read_only.description",
  },
  slackServiceUnavailable: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.slackServiceUnavailable.code,
    titleKey: "errors.connector.unavailable.slack.title",
    descriptionKey: "errors.connector.unavailable.slack.description",
  },
  telegramServiceUnavailable: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.telegramServiceUnavailable.code,
    titleKey: "errors.connector.unavailable.telegram.title",
    descriptionKey: "errors.connector.unavailable.telegram.description",
  },
  mcpServiceOffline: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpServiceOffline.code,
    titleKey: "errors.connector.offline.mcp.title",
    descriptionKey: "errors.connector.offline.mcp.description",
  },
  messageDeliveryFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.messageDeliveryFailed.code,
    titleKey: "errors.connector.failed.message_delivery.title",
    descriptionKey: "errors.connector.failed.message_delivery.description",
  },
  slackAuthenticationFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.slackAuthenticationFailed.code,
    titleKey: "errors.connector.failed.slack_auth.title",
    descriptionKey: "errors.connector.failed.slack_auth.description",
  },
  telegramAuthenticationFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.telegramAuthenticationFailed.code,
    titleKey: "errors.connector.failed.telegram_auth.title",
    descriptionKey: "errors.connector.failed.telegram_auth.description",
  },
  googleAuthenticationFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.googleAuthenticationFailed.code,
    titleKey: "errors.connector.failed.google_auth.title",
    descriptionKey: "errors.connector.failed.google_auth.description",
  },
  connectorRateLimited: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorRateLimited.code,
    titleKey: "errors.connector.failed.rate_limited.title",
    descriptionKey: "errors.connector.failed.rate_limited.description",
  },
  connectorNetworkFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorNetworkFailed.code,
    titleKey: "errors.connector.failed.network.title",
    descriptionKey: "errors.connector.failed.network.description",
  },
  connectorTimeout: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorTimeout.code,
    titleKey: "errors.connector.failed.timeout.title",
    descriptionKey: "errors.connector.failed.timeout.description",
  },
  mcpLoadFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpLoadFailed.code,
    titleKey: "errors.connector.failed.mcp_load.title",
    descriptionKey: "errors.connector.failed.mcp_load.description",
  },
  mcpConnectFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpConnectFailed.code,
    titleKey: "errors.connector.failed.mcp_connect.title",
    descriptionKey: "errors.connector.failed.mcp_connect.description",
  },
  mcpRemoveFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpRemoveFailed.code,
    titleKey: "errors.connector.failed.mcp_remove.title",
    descriptionKey: "errors.connector.failed.mcp_remove.description",
  },
  mcpToggleFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpToggleFailed.code,
    titleKey: "errors.connector.failed.mcp_toggle.title",
    descriptionKey: "errors.connector.failed.mcp_toggle.description",
  },
  mcpConfigReadFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpConfigReadFailed.code,
    titleKey: "errors.connector.failed.mcp_config_read.title",
    descriptionKey: "errors.connector.failed.mcp_config_read.description",
  },
  mcpConfigWriteFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mcpConfigWriteFailed.code,
    titleKey: "errors.connector.failed.mcp_config_write.title",
    descriptionKey: "errors.connector.failed.mcp_config_write.description",
  },
  identitySaveFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.identitySaveFailed.code,
    titleKey: "errors.connector.failed.identity_save.title",
    descriptionKey: "errors.connector.failed.identity_save.description",
  },
  identityDeleteFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.identityDeleteFailed.code,
    titleKey: "errors.connector.failed.identity_delete.title",
    descriptionKey: "errors.connector.failed.identity_delete.description",
  },
  emailProviderRejected: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.emailProviderRejected.code,
    titleKey: "errors.connector.failed.email_provider.title",
    descriptionKey: "errors.connector.failed.email_provider.description",
  },
  emailNetworkFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.emailNetworkFailed.code,
    titleKey: "errors.connector.failed.email_network.title",
    descriptionKey: "errors.connector.failed.email_network.description",
  },
  smtpRejected: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.smtpRejected.code,
    titleKey: "errors.connector.failed.smtp.title",
    descriptionKey: "errors.connector.failed.smtp.description",
  },
  mediaTransferFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.mediaTransferFailed.code,
    titleKey: "errors.connector.failed.media_transfer.title",
    descriptionKey: "errors.connector.failed.media_transfer.description",
  },
  connectorFailed: {
    code: MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS.connectorFailed.code,
    titleKey: "errors.connector.failed.unknown.title",
    descriptionKey: "errors.connector.failed.unknown.description",
  },
  outputLength: {
    code: "MW204015002",
    titleKey: "errors.model.blocked.app_output_length.title",
    descriptionKey: "app.error_message_output_length",
  },
  structuredOutput: {
    code: "MW104050005",
    titleKey: "errors.model.failed.app_structured_output.title",
    descriptionKey: "app.error_structured_output",
  },
  networkDns: {
    code: "MW104050002",
    titleKey: "errors.model.failed.app_network_dns.title",
    descriptionKey: "app.error_network_dns",
  },
  networkRefused: {
    code: "MW104021001",
    titleKey: "errors.model.denied.app_network_refused.title",
    descriptionKey: "app.error_network_refused",
  },
  networkTimeout: {
    code: "MW104032001",
    titleKey: "errors.model.timeout.app_network_timeout.title",
    descriptionKey: "app.error_network_timeout",
  },
  // 签名代理掐流（模型流 180s 零字节）的展示身份。归因事实来自 Electron 层
  // model-proxy 的流结局记录（modelProxyStreamOutcomes IPC），见
  // domains/session/errors/proxy-stream-outcome.ts。
  modelStreamIdleTimeout: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamIdleTimeout.code,
    titleKey: "errors.model.timeout.stream_idle.title",
    descriptionKey: "errors.model.timeout.stream_idle.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamIdleTimeout.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamIdleTimeout.action,
  },
  // 同源不同死法：网关返回 200 却是一条零字节的流。文案不能复用 stream_idle
  // ——那条写死「超过 {minutes} 分钟未返回」，而空流通常几秒内就返回了，照搬
  // 会把用户引向错误的排查方向。
  modelStreamEmpty: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamEmpty.code,
    titleKey: "errors.model.timeout.stream_empty.title",
    descriptionKey: "errors.model.timeout.stream_empty.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamEmpty.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelStreamEmpty.action,
  },
  networkUnreachable: {
    code: "MW104050003",
    titleKey: "errors.model.failed.app_network_unreachable.title",
    descriptionKey: "app.error_network_unreachable",
  },
  // ---- SRS v1.1 4.2.2：Moma HTTP 细分身份 ----
  modelRequestInvalid: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRequestInvalid.code,
    titleKey: "errors.model.invalid.request.title",
    descriptionKey: "errors.model.invalid.request.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRequestInvalid.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRequestInvalid.action,
  },
  contentRejected: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.contentRejected.code,
    titleKey: "errors.model.blocked.content_rejected.title",
    descriptionKey: "errors.model.blocked.content_rejected.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.contentRejected.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.contentRejected.action,
  },
  accountBalanceInsufficient: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.accountBalanceInsufficient.code,
    titleKey: "errors.model.blocked.balance_insufficient.title",
    descriptionKey: "errors.model.blocked.balance_insufficient.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.accountBalanceInsufficient.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.accountBalanceInsufficient.action,
  },
  apiKeyQuotaExceeded: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.apiKeyQuotaExceeded.code,
    titleKey: "errors.model.blocked.api_key_quota.title",
    descriptionKey: "errors.model.blocked.api_key_quota.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.apiKeyQuotaExceeded.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.apiKeyQuotaExceeded.action,
  },
  modelResponseTimeout: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResponseTimeout.code,
    titleKey: "errors.model.timeout.response_timeout.title",
    descriptionKey: "errors.model.timeout.response_timeout.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResponseTimeout.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelResponseTimeout.action,
  },
  modelTpmLimited: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelTpmLimited.code,
    titleKey: "errors.model.limited.tpm.title",
    descriptionKey: "errors.model.limited.tpm.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelTpmLimited.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelTpmLimited.action,
  },
  modelRpmLimited: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRpmLimited.code,
    titleKey: "errors.model.limited.rpm.title",
    descriptionKey: "errors.model.limited.rpm.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRpmLimited.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelRpmLimited.action,
  },
  modelProviderUnavailable: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderUnavailable.code,
    titleKey: "errors.model.unavailable.provider_unavailable.title",
    descriptionKey: "errors.model.unavailable.provider_unavailable.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderUnavailable.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelProviderUnavailable.action,
  },
  modelApiStatusFailed: {
    code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelApiStatusFailed.code,
    titleKey: "errors.model.failed.api_status.title",
    descriptionKey: "errors.model.failed.api_status.description",
    retryable: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelApiStatusFailed.retryable,
    action: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelApiStatusFailed.action,
  },
  // ---- 4.2.5 超时（客户端判定，无上游错误码） ----
  sessionNetworkTimeout: {
    code: "MW103032001",
    titleKey: "errors.session.timeout.network.title",
    descriptionKey: "errors.session.timeout.network.description",
    retryable: true,
    action: "RETRY",
  },
  sessionStreamIdleTimeout: {
    code: "MW103032002",
    titleKey: "errors.session.timeout.stream_idle.title",
    descriptionKey: "errors.session.timeout.stream_idle.description",
    retryable: true,
    action: "RETRY",
  },
} satisfies Record<string, MobileWorkErrorDefinition>;

export type MobileWorkErrorId = keyof typeof MOBILEWORK_ERROR_DEFINITIONS;

export type MobileWorkError = {
  id: MobileWorkErrorId;
  code: string;
  title: string;
  description: string;
  traceId?: string;
  causeCode?: string;
  /** 上游返回的 HTTP 状态码（有响应时）；连接失败为未定义。 */
  httpStatus?: number;
  diagnosticMessage?: string;
  retryable?: MobileWorkErrorRetryability;
  action?: MobileWorkErrorAction;
  domain?: string;
  boundary?: string;
};

export function resolveMobileWorkError(
  id: MobileWorkErrorId,
  params?: Record<string, string | number>,
): MobileWorkError {
  const definition = MOBILEWORK_ERROR_DEFINITIONS[id];
  const registered: MobileWorkErrorDefinition = definition;
  return {
    id,
    code: definition.code,
    title: t(definition.titleKey, params),
    description: t(definition.descriptionKey, params),
    ...(registered.retryable !== undefined ? { retryable: registered.retryable } : {}),
    ...(registered.action ? { action: registered.action } : {}),
  };
}

export class MobileWorkPresentationError extends Error {
  readonly presentation: MobileWorkError;

  constructor(presentation: MobileWorkError) {
    super(formatMobileWorkError(presentation));
    this.name = "MobileWorkPresentationError";
    this.presentation = presentation;
  }
}

export function createMobileWorkPresentationError(
  id: MobileWorkErrorId,
  params?: Record<string, string | number>,
): MobileWorkPresentationError {
  return new MobileWorkPresentationError(resolveMobileWorkError(id, params));
}

export function formatMobileWorkErrorTitle(error: MobileWorkError): string {
  return `${error.title}(${error.code})`;
}

const RETRY_NETWORK_UNREACHABLE_IDS = new Set<MobileWorkErrorId>([
  "sessionRetryNetworkOfficeDown",
  "sessionRetryNetworkInternetDown",
  "sessionRetryNetworkBothDown",
  "sessionRetryNetworkGate",
]);

/** 重试探测判定为网络不可达的展示身份（005/006/007/008）。 */
export function isRetryNetworkUnreachableError(
  error: MobileWorkError | null | undefined,
): error is MobileWorkError {
  return error !== null && error !== undefined && RETRY_NETWORK_UNREACHABLE_IDS.has(error.id);
}

/** 网络 gate 橙卡：有探测目标时在描述里带上 target。 */
export function resolveSessionRetryNetworkGatePresentation(target: string | null): MobileWorkError {
  const base = resolveMobileWorkError("sessionRetryNetworkGate");
  if (!target) return base;
  return {
    ...base,
    description: t("errors.session.retry.network_gate.description_with_target", { target }),
  };
}

export function formatMobileWorkError(error: MobileWorkError): string {
  return `${formatMobileWorkErrorTitle(error)}\n${error.description}`;
}

export function resolveMobileWorkHttpError(status: number, responseCode?: string): MobileWorkError {
  const error = resolveMobileWorkError(classifyMobileWorkHttpStatus(status));
  return responseCode && isMobileWorkErrorCode(responseCode)
    ? { ...error, code: responseCode }
    : error;
}

export function mobileWorkErrorMetadata(error: MobileWorkError) {
  return {
    id: error.id,
    code: error.code,
    title: error.title,
    description: error.description,
    ...(error.traceId ? { traceId: error.traceId } : {}),
    ...(error.causeCode ? { causeCode: error.causeCode } : {}),
    ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    ...(error.diagnosticMessage ? { diagnosticMessage: error.diagnosticMessage } : {}),
    ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
    ...(error.action ? { action: error.action } : {}),
    ...(error.domain ? { domain: error.domain } : {}),
    ...(error.boundary ? { boundary: error.boundary } : {}),
  };
}

function stringField(value: unknown, key: string): string | null {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field : null;
}

function nestedField(value: unknown, objectKey: string, fieldKey: string): string | null {
  if (!value || typeof value !== "object") return null;
  return stringField(Reflect.get(value, objectKey), fieldKey);
}

function numberField(value: unknown, key: string): number | null {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "number" && Number.isFinite(field) ? field : null;
}

function nestedNumberField(value: unknown, objectKey: string, fieldKey: string): number | null {
  if (!value || typeof value !== "object") return null;
  return numberField(Reflect.get(value, objectKey), fieldKey);
}

function diagnosticSource(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const nestedError = Reflect.get(value, "error");
  if (nestedError && typeof nestedError === "object") return nestedError;
  const ipcError = Reflect.get(value, "ipcError");
  return ipcError && typeof ipcError === "object" ? ipcError : value;
}

function mobileWorkErrorAction(value: unknown): MobileWorkErrorAction | undefined {
  if (
    value === "CHECK_INPUT" || value === "REAUTHENTICATE" || value === "REQUEST_PERMISSION" ||
    value === "REFRESH" || value === "CHECK_ENVIRONMENT" || value === "OPEN_SETTINGS" ||
    value === "RESOLVE_BLOCKER" || value === "COMPLETE_PREREQUISITE" || value === "REVIEW_RESULT" ||
    value === "RECOVER_OR_SUPPORT" || value === "RETRY" || value === "RETRY_LATER" ||
    value === "CONTACT_SUPPORT" || value === "NONE"
  ) {
    return value;
  }
  return undefined;
}

/**
 * 把原始异常里的可诊断字段（脱敏后）挂到稳定错误身份上。
 *
 * 展示身份始终来自注册表，这里只补 traceId / causeCode / diagnosticMessage —— 没有
 * 它们，「复制诊断信息」产出的报告除错误码和时间戳外全是 null，排查无从下手。
 * 会话错误面（session-error-classifier）与设置面（resolveMobileWorkBoundaryError）
 * 共用这一条元数据管线，不要在调用方另写一套提取。
 */
export function withDiagnosticMetadata(
  error: MobileWorkError,
  value: unknown,
  domain?: string,
): MobileWorkError {
  const source = diagnosticSource(value);
  const retryableValue = source && typeof source === "object" ? Reflect.get(source, "retryable") : undefined;
  const retryable = typeof retryableValue === "boolean" || retryableValue === "conditional"
    ? retryableValue
    : undefined;
  const traceId = stringField(source, "traceId");
  const causeCode = stringField(source, "causeCode");
  const diagnosticMessage = stringField(source, "diagnosticMessage")
    ?? (source instanceof Error && source.message.trim() ? source.message.trim() : null)
    ?? (typeof source === "string" && source.trim() ? source.trim() : null)
    ?? stringField(source, "message")
    ?? stringField(source, "error")
    ?? stringField(source, "reason");
  const action = source && typeof source === "object" ? mobileWorkErrorAction(Reflect.get(source, "action")) : undefined;
  const boundary = stringField(source, "boundary");
  return {
    ...error,
    ...(domain ? { domain } : {}),
    ...(traceId ? { traceId } : {}),
    ...(causeCode ? { causeCode } : {}),
    ...(diagnosticMessage ? { diagnosticMessage: redactMobileWorkDiagnosticText(diagnosticMessage) } : {}),
    ...(retryable !== undefined ? { retryable } : {}),
    ...(action ? { action } : {}),
    ...(boundary ? { boundary } : {}),
  };
}

/**
 * 用户展示边界的通用解析入口。结构化错误优先保真；普通异常只作为
 * 脱敏诊断上下文，展示始终使用 fallbackId 对应的稳定错误身份。
 */
export function resolveMobileWorkBoundaryError(
  value: unknown,
  fallbackId: MobileWorkErrorId,
  domain?: string,
): MobileWorkError {
  const applyBoundary = (error: MobileWorkError): MobileWorkError => domain
    ? { ...error, domain: error.domain ?? domain, boundary: error.boundary ?? domain }
    : error;
  if (value instanceof MobileWorkPresentationError) return applyBoundary(value.presentation);

  const parsed = parseMobileWorkErrorMetadata(value);
  if (parsed) return applyBoundary(parsed);

  const source = diagnosticSource(value);
  const directId = stringField(source, "id") ?? stringField(source, "errorId");
  const status = numberField(source, "status")
    ?? nestedNumberField(source, "response", "status");
  const responseCode = stringField(source, "code");
  const base = directId && isMobileWorkErrorId(directId)
    ? resolveMobileWorkError(directId)
    : status
      ? resolveMobileWorkHttpError(status, responseCode ?? undefined)
      : resolveMobileWorkError(fallbackId);
  // 状态码是排障与异常现场片段的关键事实，已知就随展示身份一起带走。
  const withStatus = status ? { ...base, httpStatus: status } : base;
  return applyBoundary(withDiagnosticMetadata(withStatus, value, domain));
}

export function resolveMobileWorkExtensionError(
  value: unknown,
  fallbackId: MobileWorkExtensionErrorId = "expertManagerFailed",
): MobileWorkError {
  const resultErrorId = stringField(value, "errorId");
  const ipcErrorId = nestedField(value, "ipcError", "id");
  const directId = typeof value === "string" && isMobileWorkExtensionErrorId(value)
    ? value
    : isMobileWorkExtensionErrorId(resultErrorId)
      ? resultErrorId
      : isMobileWorkExtensionErrorId(ipcErrorId)
        ? ipcErrorId
        : null;
  const causeCode = typeof value === "string"
    ? value
    : stringField(value, "causeCode")
      ?? stringField(value, "errorCode")
      ?? nestedField(value, "ipcError", "causeCode");
  const id = directId ?? extensionErrorIdFromCauseCode(causeCode) ?? fallbackId;
  return withDiagnosticMetadata(resolveMobileWorkError(id), value, "extension");
}

export function resolveMobileWorkConnectorError(
  value: unknown,
  fallbackId: MobileWorkConnectorErrorId = "connectorFailed",
): MobileWorkError {
  const resultErrorId = stringField(value, "errorId");
  const nestedErrorId = nestedField(value, "error", "id") ?? nestedField(value, "ipcError", "id");
  const directId = typeof value === "string" && isMobileWorkConnectorErrorId(value)
    ? value
    : isMobileWorkConnectorErrorId(resultErrorId)
      ? resultErrorId
      : isMobileWorkConnectorErrorId(nestedErrorId)
        ? nestedErrorId
        : null;
  const causeCode = typeof value === "string"
    ? value
    : stringField(value, "causeCode")
      ?? stringField(value, "errorCode")
      ?? nestedField(value, "error", "causeCode")
      ?? nestedField(value, "ipcError", "causeCode");
  const code = stringField(value, "code")
    ?? nestedField(value, "error", "code")
    ?? nestedField(value, "ipcError", "code");
  const id = directId
    ?? connectorErrorIdFromCauseCode(causeCode)
    ?? connectorErrorIdFromCode(code)
    ?? fallbackId;
  const definition = MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS[id];
  return {
    ...withDiagnosticMetadata(resolveMobileWorkError(id), value, "connector"),
    retryable: definition.retryable,
    action: definition.action,
  };
}

export function isMobileWorkErrorId(value: string): value is MobileWorkErrorId {
  return value in MOBILEWORK_ERROR_DEFINITIONS;
}

export function parseMobileWorkErrorMetadata(value: unknown): MobileWorkError | null {
  const id = stringField(value, "id");
  const code = stringField(value, "code");
  const title = stringField(value, "title");
  const description = stringField(value, "description");
  if (!id || !code || !title || !description || !isMobileWorkErrorId(id)) return null;
  const httpStatus = numberField(value, "httpStatus");
  const base = httpStatus === null
    ? { id, code, title, description }
    : { id, code, title, description, httpStatus };
  return withDiagnosticMetadata(base, value, stringField(value, "domain") ?? undefined);
}
