/** 安全面板与审批共用宿主代理和客户端鉴权；宿主令牌始终留在服务端。 */
export type VenusguardConnection = { normalizedBaseUrl: string; resolvedToken: string };

export function buildVenusguardQuery(query: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function venusguardRequest(connection: VenusguardConnection, path: string, options: {
  method?: "GET" | "PATCH" | "POST";
  body?: unknown;
  accept?: string;
  signal: AbortSignal;
}) {
  return fetch(`${connection.normalizedBaseUrl.replace(/\/+$/, "")}/venusguard${path}`, {
    method: options.method ?? "GET",
    headers: { Authorization: `Bearer ${connection.resolvedToken}`, Accept: options.accept ?? "application/json",
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
}
