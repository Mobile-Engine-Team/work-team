// 旁路检测 API（`POST {云端 MAF_URL 下发的完整地址}`，当前为网关的 `/maf/chat/completions`）
// 的 wire 映射。
//
// 这是 MAF 替换后的**唯一**线上协议实现：单轮、整段文本送检，Bearer 登录 token
// 由调用方（桌面主进程）注入。渲染层 / 引擎插件仍使用包内 V2 形状的
// `ModerateV2Request` / `ModerateV2Response`，由本模块做双向翻译，避免上层感知
// wire 细节，也避免协议出现第二份实现。
//
// 响应字段：`attack`（1=拦截，0=放行）、`category`（主题编号，新版本为三位数）、
// `reason`（拦截原因）、`errmsg`（非空表示服务端未完成检测，必须按失败处理）。

/** 新旁路 API 固定使用的模板名。 */
export const MAF_BYPASS_TEMP_NAME = "maf";

/**
 * 构造旁路检测请求体。
 *
 * - `llm_conversation_mode` 固定 1（单轮）：每条消息文本独立送检，不携带上下文；
 * - `request_body` 是唯一的内容字段（`request_bodys` 留空）；
 * - `llm_enable` / `model_choice` 固定 1（服务端默认研判路径）。
 *
 * @param {string} text
 */
export function buildMafBypassRequest(text) {
  return {
    request_body: typeof text === "string" ? text : "",
    request_bodys: "",
    llm_enable: 1,
    model_choice: 1,
    llm_conversation_mode: 1,
    llm_conf: [{ temp_name: MAF_BYPASS_TEMP_NAME, weight: 1 }],
  };
}

/** `errmsg` 非空 = 服务端未完成检测（不是「放行」）。 */
export class MafBypassError extends Error {
  /** @param {string} errmsg */
  constructor(errmsg) {
    super(`MAF bypass: ${errmsg}`);
    this.name = "MafBypassError";
    this.errmsg = errmsg;
  }
}

/** @param {Record<string, unknown>} json */
function requestIdOf(json) {
  return typeof json === "object" && json !== null
    ? "maf-bypass"
    : "maf-bypass";
}

/**
 * 把旁路检测响应翻译为 V2 `ModerateV2Response`：
 * - `attack === 1` → BLOCK（`category` 写入 RiskInfo.Category，`reason` 写入 Label）；
 * - `attack === 0` → PASS；
 * - `errmsg` 非空、`attack` 不是 0/1 → 抛 `MafBypassError`（上层按 fail-mode 降级）。
 *
 * @param {unknown} json
 * @param {string} [msgId]
 * @returns {import("./types").ModerateV2Response}
 */
export function toMafV2Response(json, msgId) {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new MafBypassError("response is not an object");
  }
  const record = /** @type {Record<string, unknown>} */ (json);
  const errmsg = typeof record.errmsg === "string" ? record.errmsg.trim() : "";
  if (errmsg.length > 0) throw new MafBypassError(errmsg);
  const attack = Number(record.attack);
  if (attack !== 0 && attack !== 1) {
    throw new MafBypassError(`unexpected attack: ${String(record.attack)}`);
  }
  const metadata = { Error: { Code: "", Message: "" }, RequestId: requestIdOf(record) };
  if (attack === 0) {
    return {
      ResponseMetadata: metadata,
      Result: { MsgID: msgId ?? "", Decision: { DecisionType: 1 }, RiskInfo: { Risks: [] } },
    };
  }
  const category = record.category === undefined || record.category === null ? "" : String(record.category);
  const reason = typeof record.reason === "string" ? record.reason : "";
  return {
    ResponseMetadata: metadata,
    Result: {
      MsgID: msgId ?? "",
      Decision: { DecisionType: 2 },
      RiskInfo: { Risks: [{ Category: category, Label: reason, Matches: [] }] },
    },
  };
}
