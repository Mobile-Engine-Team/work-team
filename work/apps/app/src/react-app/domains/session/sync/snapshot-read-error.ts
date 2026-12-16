/** 保留原读取错误与 HTTP 响应，重连沿既有分类与 Retry-After 处理。 */
export function snapshotReadError(result: { error?: unknown; response?: Response }): Error {
  return Object.assign(new Error("会话快照暂不可用", { cause: result.error }), {
    response: result.response,
  });
}
