// 传输抽象：把「怎么把请求送到 MAF」与业务逻辑解耦。
// 包本身不持有密钥、不绑定 fetch 环境——渲染层与引擎插件经宿主桥注入传输实现，
// 单测/联调注入 mockTransport。MAF 替换为旁路检测 API 后，线上 HTTP 只在桌面主进程
// （`apps/desktop/electron/mobilework/maf.mjs` + `src/bypass.mjs`）实现，本包不再提供
// `/v2/moderate` 直连传输。

import { ContentType, DecisionType, type ModerateV2Request, type ModerateV2Response } from "./types";
import type { MafGate } from "./host-contract.mjs";

/** 传输器：给定审核请求，返回 MAF 响应；失败应 throw。
 *
 *  `gate` 是随请求带上的送检类别与模型身份，供宿主（桌面主进程）在拉云端配置之前
 *  先按本机开关拦下送检。传输器只原样转发，不做开关判定。 */
export interface ModerateTransport {
  moderate(request: ModerateV2Request, gate?: MafGate): Promise<ModerateV2Response>;
}

/**
 * 云端配置不可用：宿主连「MAF 云端配置」都没拉到手，压根没发出送检请求。
 *
 * 与「MAF 服务不可达」分开的理由有两个，都必须靠这个类型表达：
 *   1. 重试没有意义——宿主在自己的拉取链路里已经静默重试过（见桌面
 *      `maf-credentials.mjs`），再退避重试只会把「发消息后几十秒才报错」变成常态；
 *   2. 要给用户一句准确的话（「配置信息拉取失败，请重试」），而不是泛泛的
 *      「安全合规检测服务暂时不可用」。
 * 客户端据此立刻降级并带上 `degradedCause`，插件据此换话术。
 */
export class MafConfigUnavailableError extends Error {
  constructor(message = "MAF cloud config unavailable") {
    super(message);
    this.name = "MafConfigUnavailableError";
  }
}

// ————————————————————————————————————————————————————————————————
// Mock 传输器：mock-first 阶段全链路联调用，无需真 MAF 服务。
// ————————————————————————————————————————————————————————————————

export interface MockRule {
  /** 命中处置：默认 block。 */
  action?: "block" | "replace";
  /** 命中标签。 */
  label?: string;
  /** replace 时的替换文本；缺省则把命中词打码。 */
  replacement?: string;
}

export interface MockTransportConfig {
  /** 词 → 处置规则；内容包含该词即命中。 */
  rules?: Record<string, MockRule>;
  /** 完全自定义：直接给出 (request)=>response，优先级最高。 */
  handler?: (request: ModerateV2Request) => ModerateV2Response;
  /** 模拟网络时延（毫秒）。 */
  latencyMs?: number;
  /** 置 true 则每次调用 throw，用于验证 fail-close。 */
  fail?: boolean;
}

function passResponse(msgId: string): ModerateV2Response {
  return {
    ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "mock" },
    Result: {
      MsgID: msgId,
      Decision: { DecisionType: DecisionType.PASS },
      RiskInfo: { Risks: [] },
    },
  };
}

/**
 * 规则驱动的 mock：内容命中任一 rule 词则按其 action 返回 BLOCK/REPLACE，
 * 否则 PASS。命中词写入 RiskInfo.Matches，便于验证本地脱敏。
 */
export function mockTransport(config: MockTransportConfig = {}): ModerateTransport {
  const rules = config.rules ?? {};
  const latency = config.latencyMs ?? 0;

  return {
    async moderate(request) {
      if (latency > 0) await new Promise((r) => setTimeout(r, latency));
      if (config.fail) throw new Error("mock MAF unavailable");
      if (config.handler) return config.handler(request);

      const content = request.Message.Content;
      const msgId = request.MsgID && request.MsgID.length > 0 ? request.MsgID : "mock-msg-1";

      const hits = Object.entries(rules).filter(([word]) => content.includes(word));
      if (hits.length === 0) return passResponse(msgId);

      const matches = hits.map(([word]) => ({ Word: word }));
      const replaceHit = hits.find(([, rule]) => rule.action === "replace");
      if (replaceHit) {
        const [word, rule] = replaceHit;
        const replacement = rule.replacement ?? content.split(word).join("*".repeat(Array.from(word).length));
        return {
          ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "mock" },
          Result: {
            MsgID: msgId,
            Decision: {
              DecisionType: DecisionType.REPLACE,
              DecisionDetail: {
                ReplaceDetail: {
                  Replacement: { Role: request.Message.Role, Content: replacement, ContentType: ContentType.TEXT },
                },
              },
            },
            RiskInfo: { Risks: [{ Category: "mock", Label: hits[0]?.[1].label ?? "mock", Matches: matches }] },
          },
        };
      }

      return {
        ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "mock" },
        Result: {
          MsgID: msgId,
          Decision: { DecisionType: DecisionType.BLOCK, DecisionDetail: { BlockDetail: {} } },
          RiskInfo: { Risks: [{ Category: "mock", Label: hits[0]?.[1].label ?? "mock", Matches: matches }] },
        },
      };
    },
  };
}
