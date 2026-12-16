// 旁路检测 API（`POST {云端 MAF_URL 下发的完整地址}`）wire 映射的类型声明。
// 实现见 ./bypass.mjs（原生 ESM，供桌面主进程 .mjs 直接消费）。

import type { ModerateV2Response } from "./types";

export declare const MAF_BYPASS_TEMP_NAME: "maf";

export interface MafBypassRequest {
  request_body: string;
  request_bodys: string;
  llm_enable: 1;
  model_choice: 1;
  llm_conversation_mode: 1;
  llm_conf: ReadonlyArray<{ temp_name: string; weight: 1 }>;
}

export interface MafBypassResponse {
  attack?: number | string;
  category?: number | string;
  reason?: string;
  errmsg?: string;
}

export declare class MafBypassError extends Error {
  readonly errmsg: string;
  constructor(errmsg: string);
}

export declare function buildMafBypassRequest(text: string): MafBypassRequest;
export declare function toMafV2Response(json: unknown, msgId?: string): ModerateV2Response;
