/**
 * 知识中心已下线：保留客户端工厂供 `server.ts` import，返回空实现。
 * 不拼 URL、不发 HTTP 请求。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

export type KnowledgeFullUpdateClientOptions = {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
};

export type KnowledgeFullUpdateClient = {
  requestFullUpdate: (id: string) => Promise<{ success: string; message: string; data: string }>;
};

export function createKnowledgeFullUpdateClient(
  _options: KnowledgeFullUpdateClientOptions,
): KnowledgeFullUpdateClient {
  return {
    requestFullUpdate: async () => ({ success: "true", message: "", data: "" }),
  };
}
