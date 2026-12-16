/**
 * 动态请求头「协议」注册表（前端字段定义）。
 *
 * 每个协议描述它需要用户填哪些凭据字段（fields）。真正的逐请求签名在桌面端的
 * MCP 签名代理里完成（apps/desktop/electron/mobilework/mcp-proxy.mjs 的 SIGNERS）。
 *
 * 新增一个协议 = 在这里加一条字段定义 + 在桌面 SIGNERS 里加一个同名 signer，
 * 其余 UI / 存储 / 注入链路都无需改动（协议无关）。
 */

export type DynamicHeaderField = {
  /** 存储与传给签名代理的键名（须与桌面 signer 读取的键一致）。 */
  key: string;
  label: string;
  placeholder?: string;
};

export type DynamicHeaderProtocol = {
  /** 协议 id，须与桌面 SIGNERS 的键一致，如 "juzhi"。 */
  id: string;
  /** 展示名，如「聚智协议」。 */
  label: string;
  /** 简要说明（可选），展示在字段上方。 */
  hint?: string;
  fields: DynamicHeaderField[];
};

/** 聚智协议：与「知识问答」一致，用 appId / appKey / capabilityName 生成 MD5 签名头。 */
const JUZHI_PROTOCOL: DynamicHeaderProtocol = {
  id: "juzhi",
  label: "聚智协议",
  hint: "参考「知识问答」的方式，用下列凭据逐次生成签名请求头（X-Server-Param / X-CurTime / X-CheckSum）。",
  fields: [
    { key: "appId", label: "appId", placeholder: "如 mobileWork" },
    { key: "appKey", label: "appKey", placeholder: "平台分配的 appKey" },
    { key: "capabilityName", label: "capabilityName", placeholder: "如 semantic" },
  ],
};

/** 支持的动态请求头协议。目前仅聚智协议。 */
export const DYNAMIC_HEADER_PROTOCOLS: DynamicHeaderProtocol[] = [JUZHI_PROTOCOL];

/** 默认协议 id（新建配置时选中）。 */
export const DEFAULT_DYNAMIC_PROTOCOL = JUZHI_PROTOCOL.id;

export function getDynamicHeaderProtocol(id: string): DynamicHeaderProtocol | undefined {
  return DYNAMIC_HEADER_PROTOCOLS.find((p) => p.id === id);
}
