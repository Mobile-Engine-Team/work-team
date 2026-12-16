export const MOBILEWORK_MODEL_ERROR_DEFINITIONS = Object.freeze({
  modelAutoRequestInvalid: Object.freeze({
    code: "MW104010001",
    retryable: false,
    action: "CHECK_INPUT",
  }),
  modelAutoTargetMissing: Object.freeze({
    code: "MW204011011",
    retryable: false,
    action: "CHECK_ENVIRONMENT",
  }),
  modelConfigReadbackFailed: Object.freeze({
    code: "MW104050015",
    retryable: "conditional",
    action: "RETRY",
  }),
  modelConfigWriteFailed: Object.freeze({
    code: "MW104050016",
    retryable: "conditional",
    action: "RETRY",
  }),
  modelConfigRollbackFailed: Object.freeze({
    code: "MW104050017",
    retryable: false,
    action: "CONTACT_SUPPORT",
  }),
  modelProviderMigrationFailed: Object.freeze({
    code: "MW104050038",
    retryable: "conditional",
    action: "CHECK_ENVIRONMENT",
  }),
  modelUnavailable: Object.freeze({
    code: "MW104030001",
    retryable: "conditional",
    action: "CHECK_ENVIRONMENT",
  }),
  // ---- Moma 模型异常对照表里「模型资源不存在」的三种细分场景 ----
  // 三者标题相同、文案不同：灰度（第 4 行）、预设未上线（第 6 行）、资源已删除（第 9 行）。
  // 码独立分配，上报侧才能区分场景。
  modelGrayUnreleased: Object.freeze({
    code: "MW104030005",
    retryable: false,
    action: "CHECK_ENVIRONMENT",
  }),
  modelPresetUnavailable: Object.freeze({
    code: "MW104030006",
    retryable: false,
    action: "CHECK_ENVIRONMENT",
  }),
  // 404 资源不存在（第 9 行）：与灰度/预设不同，表格给了「重试」入口。
  modelResourceMissing: Object.freeze({
    code: "MW104030007",
    retryable: true,
    action: "RETRY",
  }),
  composerModelUnavailable: Object.freeze({
    code: "MW104030002",
    retryable: "conditional",
    action: "CHECK_ENVIRONMENT",
  }),
  // 签名代理（desktop model-proxy）在模型流连续 180s 零字节后掐断连接的结局身份。
  // 由渲染层经 modelProxyStreamOutcomes IPC 归因后展示，与 networkTimeout(MW104032001) 同族。
  modelStreamIdleTimeout: Object.freeze({
    code: "MW104032002",
    retryable: "conditional",
    action: "RETRY_LATER",
  }),
  // 签名代理发现上游 200 但整条流零字节（既非掐流也非超时——响应头正常、body 空）
  // 时的结局身份。与 modelStreamIdleTimeout 同族，两者的差别是死法而非处置：都由
  // 代理 destroy 下游、都由渲染层经 modelProxyStreamOutcomes IPC 归因。
  modelStreamEmpty: Object.freeze({
    code: "MW104032003",
    retryable: "conditional",
    action: "RETRY_LATER",
  }),
  // ---- SRS v1.1 4.2.2 的上游 HTTP 细分身份 ----
  modelRequestInvalid: Object.freeze({
    code: "MW104010002",
    retryable: false,
    action: "CHECK_INPUT",
  }),
  contentRejected: Object.freeze({
    code: "MW104050018",
    retryable: false,
    action: "CHECK_INPUT",
  }),
  accountBalanceInsufficient: Object.freeze({
    code: "MW104050019",
    retryable: true,
    action: "RETRY_LATER",
  }),
  apiKeyQuotaExceeded: Object.freeze({
    code: "MW104050020",
    retryable: true,
    action: "RETRY_LATER",
  }),
  modelResponseTimeout: Object.freeze({
    code: "MW104032004",
    retryable: true,
    action: "RETRY",
  }),
  modelTpmLimited: Object.freeze({
    code: "MW100033002",
    retryable: true,
    action: "RETRY_LATER",
  }),
  modelRpmLimited: Object.freeze({
    code: "MW100033003",
    retryable: true,
    action: "RETRY_LATER",
  }),
  modelProviderUnavailable: Object.freeze({
    code: "MW104030004",
    retryable: "conditional",
    action: "CHECK_ENVIRONMENT",
  }),
  modelApiStatusFailed: Object.freeze({
    code: "MW104050006",
    retryable: "conditional",
    action: "RETRY",
  }),
});

export function createMobileWorkModelError(id, diagnosticMessage, options = {}) {
  const definition = MOBILEWORK_MODEL_ERROR_DEFINITIONS[id];
  if (!definition) throw new TypeError(`Unknown MobileWork model error id: ${id}`);

  const error = new Error(String(diagnosticMessage || id));
  error.name = "MobileWorkModelError";
  error.errorId = id;
  error.code = definition.code;
  error.causeCode = options.causeCode ?? id;
  error.retryable = definition.retryable;
  error.action = definition.action;
  if (options.cause !== undefined) error.cause = options.cause;
  return error;
}

export function createMobileWorkModelFailure(id, diagnosticMessage, details = {}) {
  const definition = MOBILEWORK_MODEL_ERROR_DEFINITIONS[id];
  if (!definition) throw new TypeError(`Unknown MobileWork model error id: ${id}`);

  return {
    ...details,
    ok: false,
    errorId: id,
    errorCode: definition.code,
    causeCode: details.causeCode ?? id,
    retryable: definition.retryable,
    action: definition.action,
    error: String(diagnosticMessage || id),
  };
}

export function modelErrorIdFromCode(code) {
  for (const [id, definition] of Object.entries(MOBILEWORK_MODEL_ERROR_DEFINITIONS)) {
    if (definition.code === code) return id;
  }
  return null;
}

/** Distinguishes the existing gateway's exhausted allowance from HTTP rate limits. */
export function isUpstreamTokenQuotaExhaustedMessage(message) {
  return typeof message === "string" && /remaining quantity|current remaining|剩余(?:可用)?(?:量|额度|token)|额度不足|token\s*余额/i.test(message);
}
